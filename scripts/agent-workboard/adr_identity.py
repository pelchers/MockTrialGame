"""Identity and source conventions shared by ADR backfill rows."""

import html
import json
import re


NUMBER = r"(?:\d+(?:\.\d+)*[a-z]?|[a-z])"
PHASE = re.compile(rf"^(phase|gate)[ _-]+({NUMBER})\b", re.I)
DOCUMENT = re.compile(rf"^(phase|gate)[_-]?({NUMBER})(?:[_-](.+))?$", re.I)
PHASE_KEY = re.compile(rf"(phase|gate)-({NUMBER})", re.I)
UNIT = re.compile(r"(group|lane)[_-]([a-z0-9]+)", re.I)
MARKER = re.compile(r"<!-- workboard:standalone:(start|end) (task-[0-9a-f]{12}) -->")
PAYLOAD = re.compile(r"<!-- workboard:card (\{.*\}) -->")
INLINE_CODE = re.compile(r"(?<!\x60)(\x60+)(?!\x60)(.+?)(?<!\x60)\1(?!\x60)")
INLINE_LINK = re.compile(r"!?\[([^\[\]]+)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\[\]]*\])")
EMPHASIS = re.compile(r"(?<!\w)(\*{1,3}|_{1,3})(?!\s)(.+?)(?<!\s)\1(?!\w)")


def plain_name(text):
    """Render inline Markdown used in ADR names; leave code contents and snake_case literal."""
    # Hold code aside so a path such as __init__.py or a literal asterisk is untouched.
    literals = []
    marker = "\x00"
    while marker in text:
        marker += "\x00"

    def keep_code(match):
        literals.append(match[2])
        return f"{marker}{len(literals) - 1}{marker}"

    text = INLINE_CODE.sub(keep_code, text)
    text = INLINE_LINK.sub(r"\1", text)
    # Adjacent or nested spans can expose another matched delimiter pair.
    while True:
        rendered, count = EMPHASIS.subn(r"\2", text)
        if not count:
            break
        text = rendered
    return re.sub(rf"{marker}(\d+){marker}", lambda m: literals[int(m[1])], text)


def session_scope(lane, planning_heading=""):
    """Keep the exact directory identity. The owner suffix is not a display name."""
    stem = lane.partition("@")[0]
    numbered = re.fullmatch(r"(?:f|s|session[-_ ]?)(\d+)(?:[-_ ]+(.+))?", stem, re.I)
    number = numbered[1] if numbered else None
    words = ((numbered[2] or "") if numbered else stem).replace("-", " ").replace("_", " ")
    if words.isupper():
        words = words.lower()
    if number:
        # Use the project's authored spelling and acronym casing where available.
        heading = re.fullmatch(rf"#\s+f{re.escape(number)}\s+(.+?)(?:\s*:\s*planning folder|\s*\(planning folder\))",
                               planning_heading.strip(), re.I)
        if heading:
            words = heading[1]
    name = words[:1].upper() + words[1:] if words else f"Session {number}" if number else lane
    return dict(session=lane, session_number=number, session_name=name)


def phase_description(label, kind, number):
    """Extract a phase name from a plan heading, leaving generic plan/report H1s unused."""
    label = re.sub(r"^(?:#\s+)?(?:f\d+\s+)?", "", label.strip(), flags=re.I)
    match = PHASE.match(label)
    if match:
        if (match[1].lower(), match[2].lower()) != (kind, number.lower()):
            return ""
        label = label[match.end():].lstrip(" :.,_-–—")
    if re.fullmatch(r"(?:(?:phase|gate)\s+)?(?:plan|review|report)(?:\s+report)?", label, re.I):
        return ""
    # Several source ATX headings end in a status note that wraps onto a second line.
    name = re.split(r"\s+\((?:complete(?:d)?|built and tested)\b", label, maxsplit=1, flags=re.I)[0].strip()
    return plain_name(name)


def phase_title(session, kind, number, name):
    prefix = f"S{session['session_number']}" if session["session_number"] else session["session_name"]
    unit = (f"{prefix}P{number}" if session["session_number"] and kind == "phase"
            else f"{prefix} {kind.title()} {number}")
    return f"{unit}: {name}" if name else unit


def unit_reference(suffix, heading):
    """An explicit group/lane report is evidence on its owning phase."""
    unit = UNIT.fullmatch(suffix)
    if not unit:
        return {}
    kind, ident = unit[1].lower(), unit[2].upper()
    heading = heading.removeprefix("# ").strip()
    match = re.search(rf"\b{kind}\s+{re.escape(ident)}\b\s*[:,–—-]\s*(.+)", heading, re.I)
    return dict(unit_kind=kind, unit=ident,
                unit_name=plain_name(match[1] if match else heading or f"{kind.title()} {ident}"))


def checklist_text(text):
    """Literal, single-line Markdown used for portable task titles and criteria."""
    value = html.escape(" ".join(text.splitlines()), quote=False)
    return re.sub(r"([\\\[\]*_#~!()])", r"\\\1", value)


def checked_title(lines, marker_line, title):
    """Check the title in a validated block. marker_line is its one-based source line."""
    title_index = marker_line + 2
    if title_index >= len(lines) or lines[title_index - 1].strip():
        return False
    checked = re.fullmatch(r"- \[[xX]\] (.+)", lines[title_index])
    return bool(checked and checked[1] == checklist_text(title))


def standalone_blocks(lines):
    """Mask paired board appends without renumbering the surrounding source lines."""
    masked = lines.copy()
    records = []
    start = None
    fence = None
    for index, line in enumerate(lines):
        fence_mark = re.match(r"^\s{0,3}(\x60{3,}|~{3,})", line)
        if fence_mark:
            run = fence_mark[1]
            if fence is None:
                fence = run
            elif run.startswith(fence) and not line[fence_mark.end():].strip():
                fence = None
            continue
        marker = MARKER.fullmatch(line.strip()) if fence is None else None
        if not marker:
            continue
        action, ident = marker.groups()
        if action == "start":
            start = (index, ident)
            continue
        if start and start[1] == ident:
            first = start[0]
            masked[first:index + 1] = [""] * (index + 1 - first)
            payload = PAYLOAD.fullmatch(lines[first + 1].strip())
            if payload:
                try:
                    card = json.loads(payload[1])
                except ValueError:
                    card = None
                if (isinstance(card, dict) and isinstance(card.get("title"), str) and card["title"].strip()
                        and all(isinstance(card.get(k), list) and all(isinstance(x, str) for x in card[k])
                                for k in ("criteria", "scopes"))
                        and (card.get("parent_id") is None or isinstance(card["parent_id"], str))):
                    records.append((ident, first + 1, card))
        start = None
    return masked, records
