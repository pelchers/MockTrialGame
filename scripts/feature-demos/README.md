# Recording verified feature demos

Use `record-feature-demo` in Claude or Codex after the feature passes its test. For example, a bookkeeper opens an unpaid obligation, records the payment, and reopens the balance. Supply the story's real card ID so the board can show the video on that card.

## Pace it for a person

A reviewer has to read each step: the screen before it, the action and the result. Build recipes on `pacing.mjs` in this folder. Its `pacedStep(page, steps, total)` shows a caption naming each step, holds on the screen before the action, runs it and holds on the result. `typeVisibly` types at a human speed, `beat` holds on a filled form before it is sent, `waitingFor` shows what a step waits on (a worker job, an email) with a running count of seconds, and `clearCaption` leaves a clean closing frame. The caption sits small at the bottom left on a desktop and at the top under 640 px wide, where phone tab bars and sticky buttons stay visible. The publisher measures the video and refuses one under 4 seconds a step (`--min-seconds-per-step` changes that for one publish). `demos.py verify --decode --pace` lists older recordings that run faster and need a retake.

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

Each JSON record contains schemaVersion 1, title, role, feature, video filename, sha256, recordedAt with time zone, verifiedBy, steps, stories and cardIds, plus durationSeconds and, for a retake, replaces. Keep role and filename slugs lowercase. Share only the reusable recorder and integration code across repositories. Each repository owns its fixtures, coverage ledger, card references and videos.

