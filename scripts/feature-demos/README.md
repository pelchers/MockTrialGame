# Recording verified feature demos

Use `record-feature-demo` in Claude or Codex after the feature passes its test. For example, a bookkeeper opens an unpaid obligation, records the payment, and reopens the balance. Supply the story's real card ID so the board can show the video on that card.

## Pace it for a person

A reviewer has to read each step: the screen before it, the action and the result. Build recipes on `pacing.mjs` in this folder. Its `pacedStep(page, steps, total)` shows a caption naming each step, holds on the screen before the action, runs it and holds on the result. `typeVisibly` types at a human speed, `beat` holds on a filled form before it is sent, `waitingFor` shows what a step waits on (a worker job, an email) with a running count of seconds, and `clearCaption` leaves a clean closing frame. Without narration the caption sits on the page, small at the bottom left on a desktop and at the top under 640 px wide, where phone tab bars and sticky buttons stay visible. A narrated cut moves it under the screen (below). The publisher measures the video and refuses one under 4 seconds a step (`--min-seconds-per-step` changes that for one publish). `demos.py verify --decode --pace` lists older recordings that run faster and need a retake.

## Narrate it and cut an MP4

A narrated recording is the default for new clips. A local voice speaks the clip's title and each step, and Remotion cuts the published MP4: the screen recording in the frame and the captions in a band at the bottom center under it, where they cannot cover the app's own tab bars, undo bars or toasts. The band also shows the role, "Step 2 of 5", a progress bar for the steps, and an amber "Waiting: ... (12 s)" counter while a step waits on background work. A desktop recording becomes 1920x1080 and a phone recording 1080x1920, H.264 with AAC sound, so it plays in any browser or media player.

1. Start the voice once per run with `startNarrator({ out })` from `narration.mjs`. It keeps `narrate.py` running with the model loaded.
2. Right after `page.screencast.start()`, call `startTimeline(page, { narrator, title, role, size })`. Captions then go to the timeline instead of the page, `opening(page, text)` speaks the opening line, and every `pacedStep` holds until its spoken caption ends.
3. After `page.screencast.stop()`, write `stopTimeline(page)` to a JSON file and cut it: `node scripts/feature-demos/video/render.mjs --video take.webm --timeline take.timeline.json --out take.mp4`. It prints the step start times.
4. Publish the MP4 with `--narration kokoro:af_heart` and one `--chapter SECONDS` per step. The gallery then plays from a step when you click it.

Write every line the way a person would say it to someone watching, because the voice reads it word for word. Say what the viewer sees happen ("Archive it. It drops off the list of active locations."), not what the test checks ("Archive the fixture location and verify it disappears"). Leave out pixel sizes ("on a phone", not "at 375 by 812") and sales talk. `spoken.json` lists the words that give a line away as a test script or an advert. A narrated take stops at the first one, before it speaks or films that step (`spokenTells` in `pacing.mjs`), and the publisher refuses a narrated record whose title or steps use one. A word inside straight double quotes is skipped, so an on-screen label can still be named: `Press "Verify".` The opening line is "Signed in as the owner, we will" followed by the title (not "we'll", which the voice runs into "the owner will"), so write the title as an instruction ("Add a storage location, change its hours and archive it"). `node --test scripts/feature-demos/pacing.test.mjs` checks the list.

The voice is Kokoro-82M (Apache 2.0), about 330 MB, running on the CPU with no account and no cost per clip. It loads in about ten seconds and speaks a step in under one. `DEMO_VOICE` or `--voice` picks another English voice (`af_heart` is the default; `am_michael`, `bf_emma` and `bm_george` are others). Install it once per machine:

```text
python -m pip install kokoro soundfile
python -B scripts/feature-demos/narrate.py fetch
python -B scripts/feature-demos/narrate.py check
```

After that `narrate.py` runs offline. The cutter needs Node 20.19 or later and `npm ci` once in `scripts/feature-demos/video` (Remotion 4.0.549, pinned, about 210 MB in `node_modules`, which Git ignores). It renders in Playwright's headless shell when Playwright's browsers are installed, so it needs no browser download; otherwise pass `--browser`, set `REMOTION_BROWSER`, or let Remotion download its own on first use. A 25-second clip takes about 30 seconds to cut. `node --test scripts/feature-demos/video/cut.test.mjs` checks the timeline maths without an install. Remotion is free for individuals and companies of up to three people; a larger company needs a Remotion company license.

## Publish a recording

The publisher uses Python 3.11+ and a video decoder. Use FFmpeg on PATH or OpenCV for Python. Supply a native WebM or MP4 with at least one second of decodable content. Run from the checkout containing the recording component.

```text
python scripts/feature-demos/demos.py publish --source /path/to/verified.webm --role bookkeeper --slug record-payoff --title "Record a payoff" --feature "Payments" --verified-by "Passing local browser test and saved balance readback" --story YOUR-STORY --card YOUR-CARD --step "Open the obligation and read the unpaid amount." --step "Enter the payment and verify the resulting balance."
python scripts/feature-demos/demos.py verify --decode --pace
python scripts/feature-demos/demos.py index
```

Use `record` with the same metadata, omit `--source`, and append `-- <executable> <recipe> [arguments]`. The process receives a private output path in `FEATURE_DEMO_VIDEO`. A nonzero exit discards the staged video. Use a browser recipe that exits successfully only after its visible assertions pass. Use `--root PATH` before the command to select a checkout explicitly.

## Retake a recording

A changed interaction gets a fresh slug. A retake of the same interaction, for example a slower take of a clip that `verify --pace` lists, keeps its slug so the card links and coverage stay put. Pass `--replaces` with the published clip's `sha256` from its `.demo.json`. The publisher refuses when the clip on disk has a different hash (someone else retook it first), files the earlier video and record in the Git directory under `feature-demos-retired/<role>/`, and writes `replaces` (the earlier hash, time and length) into the new record. Nothing is deleted. A failed publish puts the earlier take back.

```text
python scripts/feature-demos/demos.py publish --source /path/to/slower.webm --replaces 3f1c...e9 --role bookkeeper --slug record-payoff ...
```

## Playback and closeout

Open `.demos/index.html` to filter by role, feature or story and play a recording locally. The Markdown index links to the same role folders. A Workboard card shows a player when its exact ID occurs in a verified recording. The board discovers additions in the serving checkout.

SessionStart and PostToolUse remember observed ADR completion markers in the worktree's private Git directory. Completing a phase or checkpointing a verified card prompts the author to record its user-facing change. Invoke the skill directly for other session closeouts. Codex lists new project handlers in `/hooks` for per-handler review. The hook supplies the recording prompt, and the skill publishes the result after the test passes.

Each JSON record contains schemaVersion 1, title, role, feature, video filename, sha256, recordedAt with time zone, verifiedBy, steps, stories and cardIds, plus durationSeconds; a retake adds replaces, and a narrated cut adds narration (engine and voice) and chapters (where each step starts, in seconds). Keep role and filename slugs lowercase. Share only the reusable recorder and integration code across repositories. Each repository owns its fixtures, coverage ledger, card references and videos.

