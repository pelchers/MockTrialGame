"""Read-only Workboard backfill. The caller owns fingerprinting and persistence."""

import hashlib
import heapq
import os
from pathlib import Path
import re
import subprocess
from collections import defaultdict
from collections.abc import Iterable
from contextlib import contextmanager

from adr_identity import (DOCUMENT, NUMBER, PHASE, PHASE_KEY, UNIT, checked_title, phase_description,
                          phase_title, session_scope, standalone_blocks, unit_reference)


# Separate budgets keep a large tree diff from crowding out a push or a review.
LIMITS = {"chat": 5, "dirty": 16, "file": 20, "commit": 10, "remote": 12,
          "push": 10, "plan": 8, "evidence": 12}
FEATURE = re.compile(r"\b(?:ADR Session\s+(\d+)|f(\d+))\b", re.I)
HEADER = re.compile(r"^\[([\d-]+T[\d:.+Z-]+)\]\s+role=([\w-]+)", re.I)
HEX = re.compile(r"\b[0-9a-f]{7,64}\b", re.I)
ITEM = re.compile(r"^\s*[-*+]\s+(?:\[([ xX])\]\s+)?(.+)")


class Card:
    def __init__(self, key, title, feature, stage="Ready", author="Unknown"):
        self.row = dict(id=key, title=title, feature=feature, stage=stage, author=author,
                        description="", criteria=[], scopes=[], responsible="",completed_at=None)
        self.refs = defaultdict(list)
        self.count = defaultdict(int)

    def add(self, group, kind=None, **fields):
        self.count[group] += 1
        if len(self.refs[group]) < LIMITS[group]:
            self.refs[group].append(dict(kind=kind or group, **fields))

    def finish(self):
        refs = [ref for group in LIMITS for ref in self.refs[group]]
        for group in LIMITS:
            omitted = self.count[group] - len(self.refs[group])
            if omitted:
                name = "working-tree file" if group == "dirty" else group
                refs.append(dict(kind="evidence", label=f"{omitted} additional {name} references omitted"))
        return dict(self.row, refs=refs)


def _read(root, path):
    # A repository may contain a tracked symlink to a private file outside it.
    if path.is_file() and path.resolve().is_relative_to(root):
        return path.read_text(encoding="utf-8-sig", errors="replace")
    return ""


def _metadata(lines, name):
    for line in lines[:25]:
        key, sep, value = line.partition(":")
        if sep and key.strip("* ").casefold() == name:
            return value.strip("* `")
    return ""


def _sections(lines, primary=False):
    """Heading, one-based source line and Markdown list items, including continuations."""
    heading, number, items, level = "", 1, [], 1
    fenced = False
    continuation = False
    for n, line in enumerate(lines, 1):
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
            continuation = False
        elif fenced:
            continue
        elif match := re.match(r"^(#{1,6})\s+(.+)", line):
            depth, title = len(match[1]), match[2].strip()
            if primary and depth > max(2, level) and not PHASE.match(title):
                continuation = False
                continue
            yield heading, number, items
            heading, number, items, level = title, n, [], depth
            continuation = False
        elif match := ITEM.match(line):
            items.append([match[1], match[2].strip(), n])
            continuation = True
        elif continuation and line.strip() and line[:1].isspace():
            items[-1][1] += " " + line.strip()
        else:
            continuation = False
    yield heading, number, items


def _key(title):
    if m := PHASE.match(title):
        return f"{m[1]}-{m[2]}".lower()
    return re.sub(r"[^\w]+", "-", title.casefold()).strip("-") or "tasks"


def _checklist(card, items):
    card.row["criteria"].extend(item[1] for item in items)
    boxes = [mark.lower() == "x" for mark, _, _ in items if mark is not None]
    if boxes:
        card.row["description"] = f"ADR checklist records {sum(boxes)} of {len(boxes)} items checked."
        card.row["stage"] = "Passed" if all(boxes) else "Working" if any(boxes) else "Ready"


def _plan_state(status, location, fallback):
    status = status.lower()
    for stage, terms in (
        ("Ready for check", ("ready for check", "ready for review", "in review", "awaiting review")),
        ("Ready", ("planned", "draft", "not started", "pending", "ready")),
        ("Working", ("active", "in progress", "blocked", "working", "partial")),
        ("Passed", ("complete", "done", "passed", "closed")),
    ):
        if status.startswith(terms):
            return stage
    if location == "history":
        return "Ready for check" if fallback == "Ready" else fallback
    return fallback if fallback == "Passed" else "Working"


def _editable_paths(root, items):
    for _, text, _ in items:
        name = text.strip("`").replace("\\", "/").rstrip("/")
        if (not name or any(ord(c) < 32 or c in ':*?"<>|`' for c in name) or
                any(part.casefold() in ("", ".", "..", ".git") for part in name.split("/"))):
            continue
        if (root / name).resolve().is_relative_to(root):
            yield name


def _adr(root, dirty):
    cards, close_rules = {}, {}
    by_file = defaultdict(set)
    sources, phase_names, sessions = {}, {}, {}
    standalone = []

    def card_for(feature, key, title):
        if (feature, key) not in cards:
            cards[feature, key] = Card(f"adr:{feature}:{key}", title, feature)
        return cards[feature, key]

    def session_for(feature):
        if feature not in sessions:
            planning = _read(root, root / ".docs/planning" / feature / "README.md").splitlines()
            sessions[feature] = session_scope(feature, planning[0] if planning else "")
        return sessions[feature]

    for path in sorted((root / ".adr/orchestration").glob("*/primary_task_list.md")):
        rel, feature = path.relative_to(root).as_posix(), path.parent.name
        source = _read(root, path).splitlines()
        lines, appended = standalone_blocks(source)
        for ident, line, data in appended:
            standalone.append((feature, rel, ident, line, data, checked_title(source, line, data["title"])))
        owner = _metadata(lines, "owner")
        for title, line, items in _sections(lines, primary=True):
            if title.lower().startswith("every phase closes"):
                close_rules[feature] = (rel, line, [item[1] for item in items])
                continue
            if "template" in title.lower() or not (items or PHASE.match(title)):
                continue
            if not PHASE.match(title) and title.lower() != "definition of done":
                items = [item for item in items if item[0] is not None]
                if not items:
                    continue
            # Flat backlogs have individual tasks without phase identifiers.
            flat = title.lower() in ("", "tasks", "backlog", "primary task list")
            groups = [(item[1], item[2], [item]) for item in items] if flat else [(title, line, items)]
            for label, start, checks in groups:
                key = ("task-" + hashlib.sha256(label.encode()).hexdigest()[:20]) if flat else _key(label)
                card = card_for(feature, key, label)
                sources[feature, key] = (rel, start)
                if match := PHASE_KEY.fullmatch(key):
                    phase_names[feature, key] = phase_description(label, *match.groups())
                card.add("plan", label=label, path=rel, line=start,
                         note=f"Declared ADR owner: {owner}." if owner else "ADR task list.")
                card.row["author"] = _metadata(lines,"author") or card.row["author"]
                card.row["responsible"] = _metadata(lines,"human owner") or _metadata(lines,"responsible owner")
                _checklist(card, checks)

    # Process history first so an explicitly reopened current plan wins.
    primary_keys = set(sources)
    for location in ("history", "current"):
        docs = (root / ".adr" / location).glob("*/*.md")
        for path in sorted(docs, key=lambda p: (not p.stem.endswith("_review"), p)):
            if not path.is_file() or not path.resolve().is_relative_to(root):
                continue
            feature, rel = path.parent.name, path.relative_to(root).as_posix()
            match = DOCUMENT.fullmatch(path.stem)
            if match:
                kind, num, suffix = match.groups()
                key, title = f"{kind}-{num}".lower(), f"{kind.title()} {num}"
            else:
                key, title, suffix = _key(path.stem), path.stem.replace("_", " "), None
            card = card_for(feature, key, title)
            by_file[rel].add((feature, key))
            sources.setdefault((feature, key), (rel, 1))
            # Supporting documents are evidence, not independent completion events.
            lines = None
            if suffix:
                unit = {}
                if UNIT.fullmatch(suffix):
                    lines = _read(root, path).splitlines()
                    unit = unit_reference(suffix, lines[0] if lines else "")
                card.add("evidence", label=path.stem, path=rel, line=1, **unit)
            if suffix and location == "history":
                continue
            if lines is None:
                lines = _read(root, path).splitlines()
            if not suffix:
                if match and ((feature, key) not in primary_keys or not phase_names.get((feature, key))):
                    heading = next((line[2:] for line in lines if line.startswith("# ")), "")
                    name = phase_description(heading, kind.lower(), num)
                    if name:
                        phase_names[feature, key] = name
                if (feature, key) not in primary_keys:
                    sources[feature, key] = (rel, 1)
                status = _metadata(lines, "status")
                fallback = card.row["stage"]
                # Archiving a report or draft alone does not certify its contents.
                card.row["stage"] = _plan_state(status, location, fallback)
                card.row["author"] = _metadata(lines, "author") or card.row["author"]
                card.row["responsible"] = _metadata(lines,"human owner") or _metadata(lines,"responsible owner") or card.row["responsible"]
                if card.row['stage']=='Passed':
                    explicit=_metadata(lines,'completed') or _metadata(lines,'closed') or status
                    match_date=re.search(r'\b(\d{4}-\d{2}-\d{2})\b',explicit)
                    if not match_date:
                        match_date=re.search(r'(\d{4}-\d{2}-\d{2})\s*\((?:built|done|completed|closed)\b',_metadata(lines,'date'),re.I)
                    card.row['completed_at']=match_date[1] if match_date else None
                if not match and lines and lines[0].startswith("# "):
                    card.row["title"] = lines[0][2:]
                card.add("plan", label=path.name, path=rel, line=1,
                         note=f"Declared ADR owner: {_metadata(lines,'owner') or 'unspecified'}.")
                detail = f"{location.capitalize()} ADR"
                if status:
                    detail += f" records status '{status}'"
                card.row["description"] = (detail + ". " + card.row["description"]).strip()
                for heading, _, items in _sections(lines):
                    if location == "current" and heading.lower() in ("editable paths", "edit scope"):
                        card.row["scopes"] = sorted(set(_editable_paths(root, items)))
                    checks = [item[1] for item in items if item[0] is not None or
                              re.match(r"objectives|acceptance criteria|definition of done|validation checklist",
                                       heading, re.I)]
                    card.row["criteria"].extend(checks)
            if location == "current" and dirty:
                # Exact repo paths in a plan/report can explain a dirty file. A
                # filename, broad directory or feature number alone cannot.
                for literal in re.findall(r"`([^`\r\n]+)`", "\n".join(lines)):
                    name = literal.replace("\\", "/").removeprefix(root.as_posix() + "/")
                    if name in dirty:
                        by_file[name].add((feature, key))

    for (feature, key), card in cards.items():
        rel, line = sources[feature, key]
        scope = dict(session_for(feature), phase=None, phase_name="", kind="task", source_path=rel, source_line=line)
        if match := PHASE_KEY.fullmatch(key):
            kind, number = match[1], match[2].upper()
            name = phase_names.get((feature, key), "")
            scope.update(kind="phase", phase_kind=kind, phase=number, phase_name=name or f"{kind.title()} {number}")
            card.row["title"] = phase_title(scope, kind, number, name)
        card.row["adr_scope"] = scope
        if key.startswith("phase-") and feature in close_rules:
            rel, line, rules = close_rules[feature]
            card.row["criteria"].extend(rules)
            card.add("plan", label="Phase closure criteria", path=rel, line=line)
        card.row["criteria"] = list(dict.fromkeys(card.row["criteria"]))

    restored = {}
    for feature, rel, ident, line, data, complete in standalone:
        if ident not in restored:
            parent_id = data.get("parent_id")
            parent_key = (parent_id or "").removeprefix(f"adr:{feature}:")
            parent = cards.get((feature, parent_key))
            if not parent or parent.row["id"] != parent_id or parent.row["adr_scope"]["kind"] != "phase":
                parent = None
            scope = dict(parent.row["adr_scope"] if parent else session_for(feature), kind="task",
                         parent_id=parent_id if parent else None, source_path=rel, source_line=line)
            scope.setdefault("phase", None)
            scope.setdefault("phase_name", "")
            card = restored[ident] = Card(ident, data["title"], feature, "Passed" if complete else "Ready")
            scope_items = [(None, item, line) for item in data["scopes"]]
            card.row.update(adr_scope=scope, origin="workboard:standalone", criteria=data["criteria"],
                            scopes=list(dict.fromkeys(_editable_paths(root, scope_items))))
            cards[feature, ident] = card
        restored[ident].add("plan", label="Board-authored ADR task", path=rel, line=line)
        if complete:
            restored[ident].add("evidence", label="Task title checked in the ADR", path=rel, line=line + 3)
    return cards, by_file


@contextmanager
def _git_stream(root, *args):
    # Disable lazy fetching in partial clones and optional index refreshes.
    with subprocess.Popen(
        ["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(root), *args],
        env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
        stdout=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
    ) as proc:
        yield proc.stdout
        if proc.wait():
            raise subprocess.CalledProcessError(proc.returncode, proc.args)


def _git(root, *args):
    with _git_stream(root, *args) as stream:
        return stream.read()


def _changes(root):
    data = _git(root, "status", "--porcelain=v1", "--no-renames", "-z", "-uall")
    return {os.fsdecode(row[3:]): row[:2].decode() for row in data.split(b"\0") if row}


def _file_rank(name):
    # Prioritize source over evidence images and generated planning snapshots.
    return (name.lower().endswith((".png", ".jpg", ".webp", ".gif", ".svg", ".pdf")),
            name.startswith("."), name)


def _dirty_refs(root, dirty, cards, by_file):
    key = hashlib.sha256(os.fsencode(os.path.normcase(str(root)))).hexdigest()[:20]
    loose = Card(f"worktree:{key}", "Unattributed working-tree changes", root.name, "Working")
    loose.row["description"] = "Git reports these changes in this checkout. Task and author are unknown."
    for name in sorted(dirty, key=_file_rank):
        keys = by_file.get(name, set())
        note = "Unattributed working-tree change."
        if keys:
            note += " Task association inferred from an ADR path or exact file mention."
        for card in ([cards[k] for k in sorted(keys)] if keys else [loose]):
            card.add("dirty", "file", label=f"Unattributed · {name}", path=name,
                     note=f"{note} Git status {dirty[name]!r}.")
    return loose if loose.count["dirty"] else None


def _nul_fields(stream):
    tail = b""
    while block := stream.read(131072):
        fields = (tail + block).split(b"\0")
        tail = fields.pop()
        yield from fields
    if tail:
        raise ValueError("Incomplete Git history record.")


def _history(root):
    # One diff walk including roots and first-parent merge diffs. NUL framing
    # preserves filenames containing LF, tabs, quotes and spaces.
    with _git_stream(root, "log", "--exclude=refs/stash", "--exclude=refs/notes/*", "--all",
                     "--topo-order", "--no-renames", "--diff-merges=first-parent", "--root",
                     "--no-decorate", "--no-notes", "--no-show-signature", "--no-color",
                     "--encoding=UTF-8", "--format=%x00%H%x00%P%x00%an%x00%s", "--name-only", "-z") as stream:
        fields = _nul_fields(stream)
        next(fields, None)  # Empty field before the first header.
        while sha := next(fields, b""):
            parents = next(fields).decode().split()
            author = next(fields).decode("utf-8", "replace")
            subject = next(fields).decode("utf-8", "replace")
            names = []
            for field in fields:
                if not field:
                    break
                if not names:
                    field = field.removeprefix(b"\n")  # Git's header/diff separator
                names.append(os.fsdecode(field))
            yield sha.decode(), parents, author, subject, names


def _remote_evidence(root):
    tips = defaultdict(set)
    refs = _git(root, "for-each-ref", "--format=%(objectname)%09%(refname)%09%(symref)", "refs/remotes")
    for row in refs.decode("utf-8", "replace").splitlines():
        sha, name, symbolic = row.split("\t")
        if not symbolic:
            tips[sha].add(name)
    pushes = defaultdict(list)
    if tips:
        logs = _git(root, "reflog", "show", "--remotes", "--date=iso-strict", "--no-notes",
                    "--no-show-signature", "--format=%H%x09%gD%x09%gs")
        for row in logs.decode("utf-8", "replace").splitlines():
            sha, selector, action = row.split("\t", 2)
            if selector.startswith("refs/remotes/") and action == "update by push":
                pushes[sha].append(selector)
    return tips, pushes


def _feature_ids(cards):
    names = defaultdict(set)
    for feature, _ in cards:
        names[feature.casefold()].add(feature)
        if m := FEATURE.match(feature):
            names["f" + (m[1] or m[2])].add(feature)
    return {alias: next(iter(values)) for alias, values in names.items() if len(values) == 1}


def _subject_tasks(subject, aliases, cards):
    # Restrict association to a leading phase identifier, including CDP's
    # "ADR Session 8 Phases 6 and 9 to 13". Incidental prose is ambiguous.
    match = re.match(r"^(?:ADR Session\s+|f)(\d+)\s+(phase|gate)s?\s+"
                     rf"({NUMBER}\b(?:(?:,\s*(?:and\s+)?|\s+(?:and|to)\s+|-){NUMBER}\b)*)", subject, re.I)
    if not match:
        return []
    feature = aliases.get("f" + match[1])
    keys = []
    for part in re.split(r",\s*(?:and\s+)?|\s+and\s+", match[3].lower()):
        bounds = re.split(r"\s+to\s+|-", part)
        prefix = match[2].lower() + "-"
        if len(bounds) == 1:
            if (feature, prefix + part) in cards:
                keys.append((feature, prefix + part))
            continue
        if not all(bound.isdecimal() and len(bound) <= 9 for bound in bounds):
            continue
        start, end = int(bounds[0]), int(bounds[-1])
        # Intersect with existing cards rather than expanding an untrusted range.
        for owner, key in cards:
            number = key.removeprefix(prefix)
            if owner == feature and key.startswith(prefix) and number.isdecimal() and start <= int(number) <= end:
                keys.append((owner, key))
    return sorted(set(keys))


def _chats(root, aliases):
    folder = root / ".chat-history"
    index, seen = defaultdict(list), set()
    # Prefer the browsable split copy; the aggregate can contain newer entries.
    paths = sorted((folder / "sessions").glob("*.md")) + [folder / "user-messages.md"]
    alias_pattern = "|".join(re.escape(a) for a in sorted(aliases, key=len, reverse=True))
    names = re.compile(rf"(?<!\w)(?:{alias_pattern})(?!\w)", re.I) if aliases else None
    for path in paths:
        lines = _read(root, path).splitlines()
        starts = [(i, m) for i, line in enumerate(lines) if (m := HEADER.match(line))]
        for j, (start, header) in enumerate(starts):
            stamp, role = header.groups()
            end = starts[j + 1][0] if j + 1 < len(starts) else len(lines)
            while end > start + 1 and lines[end - 1].strip() in ("", "---"):
                end -= 1
            digest = hashlib.sha256("\n".join(lines[start:end]).encode()).digest()
            if digest in seen:
                continue
            seen.add(digest)
            hits = {}
            for i in range(start, end):
                line = lines[i]
                for sha in HEX.findall(line):
                    hits.setdefault(("sha", sha.lower()), i + 1)
                if line.startswith("Most recent commit:"):
                    continue  # A snapshot of HEAD is not the topic of the chat.
                # Exact path mentions also work in repositories without ADRs.
                for literal, link in re.findall(r"`([^`]+)`|\]\(([^)]+)\)", line):
                    name = (literal or link).replace("\\", "/").removeprefix("./")
                    name = re.sub(r"(?::\d+|#L\d+)$", "", name)
                    if "/" in name and not name.startswith("/"):
                        hits.setdefault(("path", name), i + 1)
                features = {aliases[m.group().lower()] for m in names.finditer(line)} if names else set()
                for m in FEATURE.finditer(line):
                    if feature := aliases.get("f" + (m[1] or m[2])):
                        features.add(feature)
                for feature in features:
                    hits.setdefault((feature, ""), i + 1)
                if len(features) == 1:
                    feature, = features
                    for m in re.finditer(rf"\b(phase|gate)[ _-]+({NUMBER})\b", line, re.I):
                        hits.setdefault((feature, f"{m[1]}-{m[2]}".lower()), i + 1)
            for key, line in hits.items():
                index[key].append((stamp, path.relative_to(root).as_posix(), start + 1, line, role))
    return index


def _chat_refs(card, matches):
    seen = set()
    for entries, reason in matches:
        for stamp, path, start, line, role in sorted(entries, reverse=True):
            if (path, start) not in seen:
                seen.add((path, start))
                card.add("chat", label=f"{stamp} · {role}", path=path, line=line,
                         note=f"{reason} Segment begins at line {start}.")


def scan(root: Path) -> Iterable[dict]:
    """Yield deterministic card dictionaries for a checkout, including an unborn repo."""
    root = root.resolve()
    git = (root / ".git").exists()
    dirty = _changes(root) if git else {}
    cards, by_file = _adr(root, dirty)
    loose = _dirty_refs(root, dirty, cards, by_file)
    aliases = _feature_ids(cards)
    chats = _chats(root, aliases)
    matches = defaultdict(list)
    for feature, task in cards:
        matches[feature, task].append((chats[feature, task], "Inferred from feature and phase on the same line."))

    reachable, pushes = _remote_evidence(root) if git else ({}, {})
    for sha, parents, author, subject, paths in _history(root) if git else ():
        branches = reachable.pop(sha, set())
        for parent in parents:
            reachable[parent].update(branches)
        keys = _subject_tasks(subject, aliases, cards)
        reason = "Inferred from the phase named in the commit subject."
        if not keys:
            touched = {key for path in paths if path.startswith(".adr/")
                       for key in by_file.get(path, ())}
            if len(touched) == 1:
                keys = sorted(touched)
                reason = "Inferred from the changed ADR document."
        targets = [cards[key] for key in keys]
        if not keys:
            record = Card("commit:" + sha, subject or sha[:12], root.name, "Ready for check", author)
            record.row["description"] = "Recorded Git commit. Review outcome unknown."
            targets = [record]
            reason = "Recorded in local Git history."
        segments = [entry for n in range(7, len(sha) + 1) for entry in chats.get(("sha", sha[:n]), ())]
        association = (segments, "Chat records this commit hash or prefix, possibly as its HEAD at the time.")
        for key in keys:
            matches[key].append(association)
        selected = heapq.nsmallest(LIMITS["file"], paths, key=_file_rank)
        for card in targets:
            card.add("commit", label=subject or sha[:12], sha=sha, note=f"{reason} Git author: {author}.")
            for name in selected:
                card.add("file", label=name, path=name, sha=sha,
                         note=("Changed in a shared commit. Phase and file author are unattributed."
                               if len(keys) > 1 else "Changed in this commit. File author unattributed."))
            card.count["file"] += len(paths) - len(selected)
            for branch in sorted(branches):
                card.add("remote", label=branch.removeprefix("refs/remotes/"), sha=sha,
                         note="Commit reachable from this local remote-tracking ref.")
            for selector in pushes.get(sha, ()):
                card.add("push", label=selector, sha=sha, note="Local remote-tracking reflog records 'update by push'.")
        if not keys:
            mentioned = {entry for name in paths for entry in chats.get(("path", name), ())}
            _chat_refs(record, [association, (mentioned, "Inferred from an exact changed path in the chat.")])
            yield record.finish()
    for key, card in sorted(cards.items()):
        matches[key].append((chats[key[0], ""], "Inferred from a feature mention only."))
        _chat_refs(card, matches[key])
        yield card.finish()
    if loose:
        yield loose.finish()
