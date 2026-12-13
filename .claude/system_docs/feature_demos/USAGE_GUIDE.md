# Recording a feature

Call the `record-feature-demo` skill with the feature, role and card, or use the Claude command `/record-feature-demo`. Start with the accepted story and capture the action on its test fixture. The [publisher guide](../../../scripts/feature-demos/README.md) gives the CLI entry points and prerequisites.

Pace it for a person. Each step shows a caption, holds on the screen before the action and holds on the result. Recorders do this through `scripts/feature-demos/pacing.mjs`, and the publisher refuses a new recording under 4 seconds a step. `demos.py verify --decode --pace` lists older recordings that run faster than that and need a retake.

Narrate new clips. With the voice installed (`python -m pip install kokoro soundfile`, then `narrate.py fetch`) and the cutter installed (`npm ci` in `scripts/feature-demos/video`), a recorder starts the voice with `narration.mjs`, calls `startTimeline` after `screencast.start()`, and cuts the take with `video/render.mjs`. The result is an MP4 with each step spoken, the captions in a band at the bottom center under the screen, and step start times the gallery can jump to. CDP's retake runner narrates by default; `DEMO_NARRATE=0` films the silent take.

Retake a listed clip under the same name with `publish --replaces <sha256>` (the hash in its `.demo.json`). In CDP, `e2e/demos/paced/retake.demo.ts` does this for the staff and guest journeys: set `DEMO_RETAKE=role/slug,...` and run the demos config with the filter `retake`. It replays the original journey with captions and holds, keeps the clip's title, cards and stories, and refuses canonical spec walks, which have no step boundaries to caption yet.
