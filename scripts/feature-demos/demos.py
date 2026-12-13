"""Publish and inventory tested feature recordings. Paths are relative to a checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

SLUG = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MEDIA = {".mp4", ".webm"}
# A person watching has to be able to read each step: the state before, the action and the result.
# Four seconds a step is the floor for a new recording (the user's review, 2026-12-12: the first
# library ran at a median of two seconds a step, too fast to follow).
PACE = 4.0
# Plain text for people: curly quotes, dashes, arrows, the times sign, the ellipsis character and
# non-breaking spaces are the mechanical AI-speak tells (plain-speech-convention).
PLAIN = {"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"', "\u2013": "-", "\u2014": "-",
         "\u2192": ">", "\u2190": "<", "\u00d7": "x", "\u2026": "...", "\u00a0": " ", "\u202f": " "}
TEXT_FIELDS = ("title", "feature", "verifiedBy")
# A narrated clip says its title and steps out loud. spoken.json lists what must not be said (test-script
# words, pixel sizes, sales talk); pacing.mjs reads the same file before a narrated take speaks a line.
SPOKEN = json.loads(Path(__file__).with_name("spoken.json").read_text(encoding="utf-8"))
TELLS = [(tell["id"], re.compile(tell["pattern"], re.I), tell["say"]) for tell in SPOKEN["tells"]]


def require(value, message):
    if not value:
        raise ValueError(message)


def safe_slug(value):
    require(SLUG.fullmatch(value) and not Path(value).is_reserved(), f"Invalid path segment: {value!r}")
    return value


def local(path, root):
    require(path.resolve().is_relative_to(root.resolve()) and path.resolve() == path.absolute(),
            f"Expected a local path within {root}: {path}")
    return path


def plain(text):
    for bad, good in PLAIN.items():
        text = text.replace(bad, good)
    return text


def spoken_tells(text):
    """(word, what to say instead) for each word a narrated demo must not say. Quoted labels are skipped."""
    heard = re.sub(r'"[^"]*"', " ", plain(text))
    return [(match.group(0), say) for _, pattern, say in TELLS for match in pattern.finditer(heard)]


def sayable(meta, where):
    """A narrated record's title and steps are heard, so they must read as plain speech."""
    for text in [meta["title"]] + meta["steps"]:
        for word, say in spoken_tells(text)[:1]:
            raise ValueError(f"A narrated demo says {word!r} in {text!r}. {say} ({where})")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def probe(path):
    """Require two readable frames, including one beyond the start."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        for offset in ("0", "1"):
            result = subprocess.run([ffmpeg, "-v", "error", "-i", str(path), "-ss", offset,
                                     "-frames:v", "1", "-vf", "scale=32:32", "-f", "rawvideo",
                                     "-pix_fmt", "rgb24", "pipe:1"], capture_output=True, check=True)
            require(len(result.stdout) == 3072, f"Missing video frame at {offset}s: {path}")
        return
    import cv2
    cap = cv2.VideoCapture(str(path))
    try:
        require(cap.isOpened(), f"Cannot open {path}")
        fps = cap.get(cv2.CAP_PROP_FPS)
        require(0 < fps < 300, f"Invalid frame rate: {path}")
        for _ in range(1 + max(1, int(fps))):
            ok, frame = cap.read()
            require(ok and frame is not None and min(frame.shape[:2]) > 32, f"Incomplete video: {path}")
    finally:
        cap.release()


def duration(path):
    """Seconds of playable video, counted from decoded frames (WebM headers often omit the length)."""
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        result = subprocess.run([ffprobe, "-v", "error", "-count_frames", "-select_streams", "v:0",
                                 "-show_entries", "stream=nb_read_frames,avg_frame_rate", "-of", "json",
                                 str(path)], capture_output=True, text=True, check=True)
        stream = json.loads(result.stdout)["streams"][0]
        num, _, den = stream["avg_frame_rate"].partition("/")
        return int(stream["nb_read_frames"]) * float(den or 1) / float(num)
    import cv2
    cap = cv2.VideoCapture(str(path))
    try:
        fps, frames = cap.get(cv2.CAP_PROP_FPS), 0
        require(0 < fps < 300, f"Invalid frame rate: {path}")
        while cap.grab():
            frames += 1
        return frames / fps
    finally:
        cap.release()


def check(path, meta, decode=False):
    role = safe_slug(meta["role"])
    slug = safe_slug(path.name.removesuffix(".demo.json"))
    require(path.parent.name == role and meta["schemaVersion"] == 1, f"Invalid role or version in {path}")
    video = Path(meta["video"])
    require(video.name == meta["video"] and video.stem == slug and video.suffix in MEDIA, f"Invalid video in {path}")
    for name in ("title", "feature", "verifiedBy"):
        require(isinstance(meta[name], str) and meta[name].strip(), f"Missing {name}: {path}")
    for name in ("steps", "stories", "cardIds"):
        require(isinstance(meta[name], list) and all(isinstance(x, str) and x.strip() for x in meta[name]),
                f"Invalid {name}: {path}")
    require(len(meta["steps"]) >= 2, f"Expected recorded steps and result: {path}")
    for text in [meta[name] for name in TEXT_FIELDS] + meta["steps"]:
        require(plain(text) == text, f"Use plain text (no curly quotes, dashes or arrows): {path}: {text!r}")
    require(datetime.fromisoformat(meta["recordedAt"].replace("Z", "+00:00")).tzinfo, f"Missing time zone: {path}")
    if "replaces" in meta:
        require(isinstance(meta["replaces"], dict) and re.fullmatch(r"[0-9a-f]{64}", str(meta["replaces"].get("sha256"))),
                f"Invalid replaces: {path}")
    if "narration" in meta:
        narration = meta["narration"]
        require(isinstance(narration, dict) and all(isinstance(narration.get(key), str) and narration[key].strip()
                                                    for key in ("engine", "voice")), f"Invalid narration: {path}")
        sayable(meta, path)
    if "chapters" in meta:
        chapters = meta["chapters"]
        require(isinstance(chapters, list) and len(chapters) == len(meta["steps"])
                and all(isinstance(at, (int, float)) and not isinstance(at, bool) and at >= 0 for at in chapters)
                and chapters == sorted(chapters), f"Expected one start time per step, in order: {path}")
    media = local(path.parent / video, path.parent)
    require(digest(media) == meta["sha256"], f"Hash mismatch: {media}")
    with media.open("rb") as stream:
        head = stream.read(64)
    require((video.suffix == ".webm" and head.startswith(bytes.fromhex("1a45dfa3")) and b"webm" in head)
            or (video.suffix == ".mp4" and head[4:8] == b"ftyp"), f"Wrong media format: {media}")
    if decode:
        probe(media)


def too_fast(path, meta):
    """Seconds per step when the recording runs under PACE, else None. Decodes the video."""
    seconds = meta.get("durationSeconds") or duration(path.parent / meta["video"])
    per_step = seconds / len(meta["steps"])
    return round(per_step, 1) if per_step < PACE else None


def inventory(root, decode=False, pace=None):
    directory = local(root / ".demos", root)
    rows = []
    accounted = set()
    for path in sorted(directory.glob("*/*.demo.json")):
        local(path, directory)
        meta = json.loads(path.read_text(encoding="utf-8-sig"))
        check(path, meta, decode)
        if pace is not None:
            fast = too_fast(path, meta)
            if fast is not None:
                pace.append((path.relative_to(root).as_posix(), fast))
        accounted.add(path.parent / meta["video"])
        rows.append(meta)
    for path in directory.glob("*/*"):
        if path.suffix.lower() in MEDIA:
            require(path in accounted, f"Video missing its demo record: {path}")
    return rows


def atomically_write(path, text):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent,
                                     prefix=".publishing-", delete=False) as temp:
        temp.write(text)
    try:
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def index(root):
    rows = inventory(root)
    directory = root / ".demos"
    directory.mkdir(exist_ok=True)
    lines = ["# Feature demos", "", f"{len(rows)} verified recordings grouped by the role used in the video.", ""]
    lines += ["[Browse and play the video library](index.html)", ""]
    if (directory / "coverage.json").exists():
        lines += ["[Full story and role inventory](coverage.json)", ""]
    if (directory / "COVERAGE.md").exists():
        lines += ["[Story and role coverage](COVERAGE.md)", ""]
    role = None
    for row in rows:
        if role != row["role"]:
            role = row["role"]
            lines += ["## " + role.replace("-", " ").title(), ""]
        title = row["title"].replace("[", "\\[").replace("]", "\\]").replace("\n", " ")
        lines += [f"- [{title}]({role}/{row['video']})  /  [Steps and verification]({role}/{Path(row['video']).stem}.demo.json)"]
        lines += [""]
    atomically_write(local(directory / "README.md", directory), "\n".join(lines))
    template = Path(__file__).with_name("gallery.html").read_text(encoding="utf-8")
    data = json.dumps(rows, ensure_ascii=True).replace("<", "\\u003c")
    atomically_write(local(directory / "index.html", directory), template.replace("DEMO_CATALOG_JSON", data))


def retired_dir(root):
    """Where a retake files the clip it replaces: inside the git directory, so it is never committed,
    formatted or synced, and stays recoverable. Outside git, a .demos-retired folder beside .demos."""
    git = subprocess.run(["git", "rev-parse", "--absolute-git-dir"], cwd=root, capture_output=True, text=True)
    return Path(git.stdout.strip()) / "feature-demos-retired" if git.returncode == 0 else root / ".demos-retired"


def retire(root, folder, path, slug, expected):
    """Move the published pair aside for a retake. Refuses when the clip is not the one the retake replaces."""
    require(path.exists(), f"Nothing to replace: {path}")
    old = json.loads(path.read_text(encoding="utf-8-sig"))
    require(old.get("sha256") == expected,
            f"{path} changed since the retake started: it holds {str(old.get('sha256'))[:12]}, not {expected[:12]}")
    shelf = retired_dir(root) / path.parent.name
    shelf.mkdir(parents=True, exist_ok=True)
    # Named by the retired take's recording time to the microsecond; two takes recorded in the same
    # instant get a counter, so the shelf never overwrites a take and never refuses one.
    stamp = re.sub(r"[^0-9]", "", old["recordedAt"])[:20]
    video = local(folder / old["video"], folder)
    for n in range(1, 1000):
        mark = stamp if n == 1 else f"{stamp}-{n}"
        moves = [(video, shelf / f"{slug}.{mark}{video.suffix}"), (path, shelf / f"{slug}.{mark}.demo.json")]
        if not any(dst.exists() for _, dst in moves):
            break
    else:
        raise ValueError(f"Too many retired takes named {slug}.{stamp} in {shelf}")
    done = []
    try:
        for src, dst in moves:
            shutil.move(src, dst)
            done.append((src, dst))
    except BaseException:
        for src, dst in reversed(done):
            shutil.move(dst, src)
        raise
    return old, done


def publish(root, args, source):
    role, slug = safe_slug(args.role), safe_slug(args.slug)
    require(source.is_file() and source.suffix.lower() in MEDIA, "Supply a WebM or MP4 recording.")
    folder = local(root / ".demos" / role, root)
    folder.mkdir(parents=True, exist_ok=True)
    path = local(folder / (slug + ".demo.json"), folder)
    video = local(folder / (slug + source.suffix.lower()), folder)
    meta = dict(schemaVersion=1, title=plain(args.title), role=role, video=video.name, feature=plain(args.feature),
                recordedAt=datetime.now(timezone.utc).isoformat(), sha256=digest(source),
                verifiedBy=plain(args.verified_by), stories=args.story, steps=[plain(x) for x in args.step],
                cardIds=args.card)
    if args.narration:
        engine, _, voice = args.narration.partition(":")
        require(engine and voice, "Name the voice as engine:voice, for example kokoro:af_heart")
        meta["narration"] = {"engine": engine, "voice": voice, "captions": "bottom center, under the screen"}
        sayable(meta, "publish")  # Before the earlier take is moved to the shelf.
    if args.chapter:
        meta["chapters"] = [round(at, 2) for at in args.chapter]
    with tempfile.TemporaryDirectory(dir=folder, prefix=".publishing-") as tmp:
        staged = Path(tmp) / video.name
        shutil.copyfile(source, staged)
        require(digest(staged) == meta["sha256"], "Source changed during capture.")
        probe(staged)
        seconds = duration(staged)
        floor = args.min_seconds_per_step * len(meta["steps"])
        require(seconds >= floor, f"Too fast to follow: {seconds:.1f} s for {len(meta['steps'])} steps. "
                f"Hold each step at least {args.min_seconds_per_step:g} s (before, action, result).")
        meta["durationSeconds"] = round(seconds, 1)
        require(all(at < seconds for at in meta.get("chapters", [])), "A step starts after the end of the video.")
        # Exclusive links make concurrent publishers unable to overwrite an existing clip. A retake names
        # the clip it replaces by hash (--replaces), so it can only swap out the clip it was started for.
        moved = []
        if args.replaces:
            old, moved = retire(root, folder, path, slug, args.replaces)
            meta["replaces"] = {key: old[key] for key in ("sha256", "recordedAt", "durationSeconds") if key in old}
        else:
            require(not path.exists(), f"Demo already published: {path}")
        try:
            os.link(staged, video)
            try:
                check(path, meta)
                candidate = Path(tmp) / path.name
                candidate.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
                os.link(candidate, path)
            except BaseException:
                video.unlink(missing_ok=True)
                raise
        except BaseException:
            for src, dst in reversed(moved):
                shutil.move(dst, src)
            raise
    print(path.relative_to(root) if not moved else f"{path.relative_to(root)} (replaced; the earlier take is in {moved[0][1].parent})")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("index")
    verify = commands.add_parser("verify")
    verify.add_argument("--decode", action="store_true")
    verify.add_argument("--pace", action="store_true",
                        help=f"list recordings under {PACE:g} s a step (they need a paced retake)")
    verify.add_argument("--strict-pace", action="store_true", help="fail when any recording is under pace")
    for name in ("record", "publish"):
        cmd = commands.add_parser(name)
        for arg in ("role", "slug", "title", "feature", "verified-by"):
            cmd.add_argument("--" + arg, required=True)
        for arg in ("step", "story", "card"):
            cmd.add_argument("--" + arg, action="append", default=[], required=arg == "step")
        cmd.add_argument("--min-seconds-per-step", type=float, default=PACE)
        cmd.add_argument("--replaces", metavar="SHA256",
                         help="retake: replace the published clip with this hash; the earlier take is kept aside")
        cmd.add_argument("--narration", metavar="ENGINE:VOICE",
                         help="a narrated cut (video/render.mjs), for example kokoro:af_heart")
        cmd.add_argument("--chapter", type=float, action="append", default=[], metavar="SECONDS",
                         help="where each step starts in the video, one per --step, in order")
        if name == "publish":
            cmd.add_argument("--source", type=Path, required=True)
        else:
            cmd.add_argument("recipe", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    if args.action == "index":
        index(root)
    elif args.action == "verify":
        fast = [] if (args.pace or args.strict_pace) else None
        rows = inventory(root, args.decode, fast)
        print(f"{len(rows)} verified recordings")
        if fast:
            print(f"{len(fast)} play faster than {PACE:g} s a step and need a paced retake:")
            for rel, per_step in fast:
                print(f"  {per_step:4.1f} s/step  {rel}")
            if args.strict_pace:
                sys.exit(1)
    elif args.action == "publish":
        publish(root, args, args.source)
    else:
        recipe = args.recipe[1:] if args.recipe[:1] == ["--"] else args.recipe
        require(recipe, "Supply a recording recipe after --")
        with tempfile.TemporaryDirectory(prefix="feature-demo-") as tmp:
            source = Path(tmp) / "capture.webm"
            subprocess.run(recipe, cwd=root, env={**os.environ, "FEATURE_DEMO_VIDEO": str(source)}, check=True)
            publish(root, args, source)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, ImportError, subprocess.CalledProcessError) as exc:
        sys.exit(str(exc))

