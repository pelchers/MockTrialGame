"""Speak demo captions with a local voice model (record-feature-demo).

The narrated cut (video/render.mjs) plays one clip per caption. Kokoro-82M runs on the CPU, needs no
account and costs nothing per clip; it loads in about ten seconds and then speaks a step caption in
under one. `serve` keeps one model loaded for a whole recording: the recorder (narration.mjs) writes a
JSON line per caption on stdin and reads back the clip's file and length, so each step can hold until
its narration ends.

    python -B scripts/feature-demos/narrate.py check
    python -B scripts/feature-demos/narrate.py say --out hello.wav "Open the car page."
    python -B scripts/feature-demos/narrate.py serve --out DIR
    python -B scripts/feature-demos/narrate.py fetch      # once per machine, downloads the model

Install once: python -m pip install kokoro soundfile, then `fetch`. Everything else runs offline.
"""
import argparse
import json
import os
from pathlib import Path
import sys

MODEL = "hexgrad/Kokoro-82M"
VOICE = "af_heart"
RATE = 24000
# American (a) and British (b) English voices; the first letter of a Kokoro voice names its accent.
ACCENTS = {"a", "b"}


def load(voice, offline=True):
    """Returns say(text, path) -> seconds. Kokoro prints progress to stdout, so it runs with stdout on stderr."""
    if offline:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
    if voice[:1] not in ACCENTS:
        raise ValueError(f"Use an English Kokoro voice (af_*, am_*, bf_*, bm_*), not {voice!r}")
    try:
        import numpy as np
        import soundfile as sf
        from kokoro import KPipeline
    except ImportError as exc:
        raise ImportError(f"{exc}. Install the voice once: python -m pip install kokoro soundfile, "
                          "then python -B scripts/feature-demos/narrate.py fetch") from exc
    try:
        pipe = KPipeline(lang_code=voice[0], repo_id=MODEL)
        pipe.load_voice(voice)
    except Exception as exc:
        raise OSError(f"The {MODEL} model or the {voice} voice is not on this machine ({exc}). "
                      "Download it once: python -B scripts/feature-demos/narrate.py fetch") from exc

    def say(text, path, speed=1.0):
        chunks = [audio for _, _, audio in pipe(text, voice=voice, speed=speed)]
        if not chunks:
            raise ValueError(f"Nothing to say for {text!r}")
        audio = np.concatenate([np.asarray(chunk, dtype="float32") for chunk in chunks])
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(str(path), audio, RATE, subtype="PCM_16")
        return round(len(audio) / RATE, 3)

    return say


def serve(args, out):
    # On Windows stdin is read in the console code page, so a curly apostrophe sent as UTF-8 arrived as
    # three characters and the voice spoke them ("salesperson a euro ... s menu"). Read UTF-8, and echo
    # the text back so the recorder can refuse a line that changed on the way (narration.mjs).
    sys.stdin.reconfigure(encoding="utf-8")
    say = load(args.voice)
    folder = args.out.resolve()
    reply({"ready": True, "engine": "kokoro", "model": MODEL, "voice": args.voice}, out)
    for line in sys.stdin:
        if not line.strip():
            continue
        request = {}
        try:
            request = json.loads(line)
            name = Path(str(request["name"])).name
            if not name.endswith(".wav") or name != request["name"]:
                raise ValueError(f"Expected a plain .wav file name, not {request['name']!r}")
            path = folder / name
            text = str(request["text"])
            seconds = say(text, path, float(request.get("speed", args.speed)))
            reply({"id": request.get("id"), "file": str(path), "seconds": seconds, "text": text}, out)
        except Exception as exc:  # One bad caption fails its own request, not the recording's voice.
            reply({"id": request.get("id"), "error": str(exc)}, out)


def reply(message, out):
    out.write(json.dumps(message) + "\n")
    out.flush()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--voice", default=VOICE, help=f"Kokoro voice (default {VOICE})")
    parser.add_argument("--speed", type=float, default=1.0)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("check")
    commands.add_parser("fetch")
    say = commands.add_parser("say")
    say.add_argument("--out", type=Path, required=True)
    say.add_argument("text")
    serving = commands.add_parser("serve")
    serving.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    # Replies own stdout; anything the model libraries print goes to stderr.
    out, sys.stdout = sys.stdout, sys.stderr
    if args.action == "serve":
        serve(args, out)
    elif args.action == "say":
        reply({"file": str(args.out.resolve()), "seconds": load(args.voice)(args.text, args.out.resolve(), args.speed)}, out)
    else:
        load(args.voice, offline=args.action == "check")
        reply({"ok": True, "engine": "kokoro", "model": MODEL, "voice": args.voice}, out)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, ImportError) as exc:
        sys.exit(str(exc))
