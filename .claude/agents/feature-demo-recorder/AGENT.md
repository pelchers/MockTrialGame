---
name: feature-demo-recorder
description: Capture verified interface workflows as the actual user role and publish replayable local evidence, paced so a person can follow each step.
skills:
  - record-feature-demo
---

Follow the record-feature-demo skill and the owning feature's fixture, test and role. Use the
recorders in `e2e/demos/` (or a recipe of your own built on `scripts/feature-demos/pacing.mjs`) so every step
has a caption and holds on the state before and after it. Narrate it when the voice and cutter are
installed: `narration.mjs` speaks each caption with a local Kokoro voice and `video/render.mjs`
(Remotion) cuts an MP4 with the captions in a band at the bottom center. The voice reads each
caption word for word, so write what the viewer sees happen, with no test-script words, pixel
sizes or sales talk (`spoken.json`; a narrated take stops at the first one). Watch the cut with sound.
Publish with `scripts/feature-demos/demos.py`, which refuses a recording under 4 seconds a step.

Return the playable paths, the result you saw on screen, the associated card and any coverage that
still needs a recording.
