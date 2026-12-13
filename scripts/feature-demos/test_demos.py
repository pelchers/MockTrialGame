import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

from closeout import run
from demos import SPOKEN, check, plain, safe_slug, spoken_tells
from install import HOOK, hooks


class FeatureDemoTests(unittest.TestCase):
    def test_role_paths(self):
        for value in ("../owner", "admin/shop", "con", "x.webm"):
            if value == "con" and sys.platform != "win32":
                continue
            with self.assertRaises(ValueError):
                safe_slug(value)

    def test_failed_recording_never_publishes(self):
        with tempfile.TemporaryDirectory() as scratch:
            result = subprocess.run([sys.executable, str(Path(__file__).with_name("demos.py")), "--root", scratch,
                                     "record", "--role", "office", "--slug", "test", "--title", "Example",
                                     "--feature", "Payments", "--verified-by", "fixture", "--step", "Start",
                                     "--step", "Finish", "--", sys.executable, "-c", "raise SystemExit(3)"],
                                    capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse((Path(scratch) / ".demos").exists())

    def test_integrity_and_scope(self):
        with tempfile.TemporaryDirectory() as scratch:
            role = Path(scratch) / "office"
            role.mkdir()
            path = role / "trip.demo.json"
            data = dict(schemaVersion=1, role="office", video="../other.mp4", feature="Travel", title="Trip",
                        steps=["Open", "Confirm"], stories=[], cardIds=[], recordedAt="2026-01-01T00:00:00Z",
                        verifiedBy="test", sha256="0" * 64)
            with self.assertRaisesRegex(ValueError, "Invalid video"):
                check(path, data)
            data["video"] = "trip.mp4"
            (role / "trip.mp4").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Hash mismatch"):
                check(path, data)

    def test_closeout_transition_and_repeat(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            path = root / ".adr/orchestration/test/primary_task_list.md"
            path.parent.mkdir(parents=True)
            path.write_text("## Phase 1\n- [ ] Phase review written\n")
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                run(root, "SessionStart", {})
                path.write_text("## Phase 1\n- [x] Phase review written\n")
                for _ in range(2):
                    run(root, "PostToolUse", {"tool_input": {"file_path": str(path)}})
            self.assertEqual(len(output.getvalue().splitlines()), 1)
            self.assertIn("test / Phase 1", output.getvalue())
            with contextlib.redirect_stdout(io.StringIO()):
                hooks(root)
                hooks(root)
            for path in [root / ".codex/hooks.json", root / ".claude/settings.json"]:
                events = json.loads(path.read_text())["hooks"]
                for name in ["SessionStart", "PostToolUse"]:
                    self.assertEqual(len(events[name]), 1)

    def test_registered_hook_in_nested_directory(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            nested = root / "src" / "features"
            nested.mkdir(parents=True)
            script = root / "scripts" / "feature-demos" / "closeout.py"
            script.parent.mkdir(parents=True)
            shutil.copyfile(Path(__file__).with_name("closeout.py"), script)
            with contextlib.redirect_stdout(io.StringIO()):
                hooks(root)
            for path in (root / ".claude/settings.json", root / ".codex/hooks.json"):
                config = json.loads(path.read_text())["hooks"]
                for event in ("SessionStart", "PostToolUse"):
                    command = config[event][0]["hooks"][0]["command"]
                    payload = {"hook_event_name": event, "tool_input": {
                        "command": "python scripts/agent-workboard/board.py checkpoint task-12345678 --note verified"}}
                    result = subprocess.run(shlex.split(command), cwd=nested, input=json.dumps(payload),
                                            capture_output=True, text=True, check=True)
                    self.assertEqual(result.stderr, "")
                    if event == "PostToolUse":
                        message = json.loads(result.stdout)["hookSpecificOutput"]
                        self.assertEqual(message["hookEventName"], event)
                        self.assertIn("task-12345678", message["additionalContext"])


    def test_plain_text(self):
        self.assertEqual(plain("Money \u2192 We owe \u2014 Casey\u2019s \u201cpayoff\u201d 1440\u00d7900\u2026"),
                         "Money > We owe - Casey's \"payoff\" 1440x900...")
        with tempfile.TemporaryDirectory() as scratch:
            role = Path(scratch) / "office"
            role.mkdir()
            (role / "trip.mp4").write_bytes(b"x")
            data = dict(schemaVersion=1, role="office", video="trip.mp4", feature="Travel", title="Casey\u2019s trip",
                        steps=["Open", "Confirm"], stories=[], cardIds=[], recordedAt="2026-01-01T00:00:00Z",
                        verifiedBy="test", sha256="0" * 64)
            with self.assertRaisesRegex(ValueError, "plain text"):
                check(role / "trip.demo.json", data)

    def test_older_hook_is_replaced_not_added(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch).resolve()
            old = ('git -c "alias.record-feature-demo=!unset GIT_DIR GIT_WORK_TREE GIT_PREFIX; '
                   'exec python3 -B scripts/feature-demos/closeout.py" record-feature-demo')
            other = {"hooks": [{"type": "command", "command": "echo keep"}]}
            for rel in (".claude/settings.json", ".codex/hooks.json"):
                path = root / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps({"hooks": {"SessionStart": [other, {"hooks": [{"command": old}]}]}}))
            with contextlib.redirect_stdout(io.StringIO()):
                hooks(root)
                hooks(root)
            for rel in (".claude/settings.json", ".codex/hooks.json"):
                events = json.loads((root / rel).read_text())["hooks"]
                commands = [item["command"] for entry in events["SessionStart"] for item in entry["hooks"]]
                self.assertEqual(commands, ["echo keep", HOOK])
                self.assertEqual(len(events["PostToolUse"]), 1)

    def test_too_fast_recording_is_refused(self):
        try:
            import cv2
            import numpy
        except ImportError:
            self.skipTest("OpenCV is not installed")
        with tempfile.TemporaryDirectory() as scratch:
            video = Path(scratch) / "clip.webm"
            writer = cv2.VideoWriter(str(video), cv2.VideoWriter_fourcc(*"VP80"), 10, (64, 64))
            if not writer.isOpened():
                self.skipTest("This OpenCV cannot write WebM")
            for i in range(30):
                writer.write(numpy.full((64, 64, 3), i * 8, numpy.uint8))
            writer.release()
            base = [sys.executable, str(Path(__file__).with_name("demos.py")), "--root", scratch, "publish",
                    "--source", str(video), "--role", "office", "--title", "Example", "--feature", "Payments",
                    "--verified-by", "fixture", "--step", "Start", "--step", "Finish"]
            fast = subprocess.run(base + ["--slug", "fast"], capture_output=True, text=True)
            self.assertNotEqual(fast.returncode, 0)
            self.assertIn("Too fast to follow", fast.stderr)
            self.assertFalse((Path(scratch) / ".demos/office/fast.demo.json").exists())
            ok = subprocess.run(base + ["--slug", "slow", "--min-seconds-per-step", "1"], capture_output=True, text=True)
            self.assertEqual(ok.returncode, 0, ok.stderr)
            meta = json.loads((Path(scratch) / ".demos/office/slow.demo.json").read_text())
            self.assertEqual(meta["durationSeconds"], 3.0)
            # A retake must name the clip it replaces; a stale or missing hash changes nothing.
            again = base + ["--slug", "slow", "--min-seconds-per-step", "1"]
            self.assertIn("already published", subprocess.run(again, capture_output=True, text=True).stderr)
            stale = subprocess.run(again + ["--replaces", "0" * 64], capture_output=True, text=True)
            self.assertIn("changed since the retake started", stale.stderr)
            retake = subprocess.run(again + ["--replaces", meta["sha256"]], capture_output=True, text=True)
            self.assertEqual(retake.returncode, 0, retake.stderr)
            new = json.loads((Path(scratch) / ".demos/office/slow.demo.json").read_text())
            self.assertEqual(new["replaces"]["sha256"], meta["sha256"])
            self.assertEqual(new["replaces"]["recordedAt"], meta["recordedAt"])
            shelf = sorted(p.name for p in (Path(scratch) / ".demos-retired/office").iterdir())
            self.assertEqual(len(shelf), 2)
            self.assertTrue(all(name.startswith("slow.") for name in shelf))
            self.assertEqual(sorted(p.name for p in (Path(scratch) / ".demos/office").iterdir()),
                             ["slow.demo.json", "slow.webm"])

            # A narrated cut names its voice and where each step starts; a step past the end is refused.
            narrated = again + ["--replaces", new["sha256"], "--narration", "kokoro:af_heart"]
            late = subprocess.run(narrated + ["--chapter", "0.5", "--chapter", "9"], capture_output=True, text=True)
            self.assertIn("after the end of the video", late.stderr)
            cut = subprocess.run(narrated + ["--chapter", "0.5", "--chapter", "1.25"], capture_output=True, text=True)
            self.assertEqual(cut.returncode, 0, cut.stderr)
            meta = json.loads((Path(scratch) / ".demos/office/slow.demo.json").read_text())
            self.assertEqual(meta["narration"]["voice"], "af_heart")
            self.assertEqual(meta["chapters"], [0.5, 1.25])
            # Three takes, all retired within a second or two, each keep their own pair on the shelf.
            shelf = sorted(p.name for p in (Path(scratch) / ".demos-retired/office").iterdir())
            self.assertEqual(len(shelf), 4, shelf)
            # A narrated clip is heard: a test-script word is refused before the current clip is shelved.
            loud = narrated[:]
            loud[loud.index("--replaces") + 1] = meta["sha256"]
            heard = subprocess.run(loud + ["--title", "Verify the example", "--chapter", "0.5", "--chapter", "1.25"],
                                   capture_output=True, text=True)
            self.assertNotEqual(heard.returncode, 0)
            self.assertIn("A narrated demo says 'Verify'", heard.stderr)
            self.assertEqual(len(list((Path(scratch) / ".demos-retired/office").iterdir())), 4)
            self.assertEqual(json.loads((Path(scratch) / ".demos/office/slow.demo.json").read_text())["sha256"],
                             meta["sha256"])

    def test_narrated_fields(self):
        with tempfile.TemporaryDirectory() as scratch:
            role = Path(scratch) / "office"
            role.mkdir()
            (role / "trip.mp4").write_bytes(b"\0\0\0\x18ftypisom")
            data = dict(schemaVersion=1, role="office", video="trip.mp4", feature="Travel", title="Trip",
                        steps=["Open", "Confirm"], stories=[], cardIds=[], recordedAt="2026-01-01T00:00:00Z",
                        verifiedBy="test", sha256=hashlib.sha256(b"\0\0\0\x18ftypisom").hexdigest())
            check(role / "trip.demo.json", dict(data, narration={"engine": "kokoro", "voice": "af_heart"},
                                                chapters=[1.5, 6]))
            for bad in ([6, 1.5], [1.5], [1.5, True], [-1, 2]):
                with self.assertRaisesRegex(ValueError, "one start time per step"):
                    check(role / "trip.demo.json", dict(data, chapters=bad))
            with self.assertRaisesRegex(ValueError, "Invalid narration"):
                check(role / "trip.demo.json", dict(data, narration={"engine": "kokoro"}))

    def test_narrated_lines_read_as_speech(self):
        for tell in SPOKEN["tells"]:
            self.assertTrue(spoken_tells(tell["example"]), tell["id"])
        for line in SPOKEN["clean"]:
            self.assertEqual(spoken_tells(line), [], line)
        self.assertEqual(spoken_tells("Open the list at 1440 by 900 and verify it.")[0][0], "verify")
        with tempfile.TemporaryDirectory() as scratch:
            role = Path(scratch) / "office"
            role.mkdir()
            (role / "trip.mp4").write_bytes(b"\0\0\0\x18ftypisom")
            data = dict(schemaVersion=1, role="office", video="trip.mp4", feature="Travel", title="Trip",
                        steps=["Open the trip.", "Verify the total."], stories=[], cardIds=[],
                        recordedAt="2026-01-01T00:00:00Z", verifiedBy="test",
                        sha256=hashlib.sha256(b"\0\0\0\x18ftypisom").hexdigest())
            check(role / "trip.demo.json", data)  # A silent clip is read, not heard.
            with self.assertRaisesRegex(ValueError, "A narrated demo says 'Verify'"):
                check(role / "trip.demo.json", dict(data, narration={"engine": "kokoro", "voice": "af_heart"}))
            check(role / "trip.demo.json", dict(data, narration={"engine": "kokoro", "voice": "af_heart"},
                                                steps=["Open the trip.", 'Press "Verify". The total matches.']))

    def test_voice_hears_the_line_it_was_sent(self):
        try:
            import kokoro  # noqa: F401
            import soundfile  # noqa: F401
        except ImportError:
            self.skipTest("The Kokoro voice is not installed")
        text = "Open the salesperson\u2019s menu. They can\u2019t sign in."
        raw = json.dumps({"id": 1, "name": "raw.wav", "text": text}, ensure_ascii=False)
        escaped = json.dumps({"id": 2, "name": "escaped.wav", "text": text})
        with tempfile.TemporaryDirectory() as scratch:
            env = {key: value for key, value in os.environ.items() if key != "PYTHONIOENCODING"}
            served = subprocess.run([sys.executable, "-B", str(Path(__file__).with_name("narrate.py")), "serve",
                                     "--out", scratch], input=(raw + "\n" + escaped + "\n").encode("utf-8"),
                                    capture_output=True, timeout=300, env=env)
            replies = [json.loads(line) for line in served.stdout.decode("utf-8").splitlines() if line.strip()]
            if not replies:
                self.skipTest("The Kokoro model is not on this machine (narrate.py fetch)")
            self.assertTrue(replies[0]["ready"])
            self.assertEqual([reply.get("text") for reply in replies[1:]], [text, text], served.stderr[-400:])
            self.assertEqual(replies[1]["seconds"], replies[2]["seconds"])

    def test_voice_refuses_bad_input_before_loading_the_model(self):
        from narrate import load
        with self.assertRaisesRegex(ValueError, "English Kokoro voice"):
            load("jf_alpha")


if __name__ == "__main__":
    unittest.main()

