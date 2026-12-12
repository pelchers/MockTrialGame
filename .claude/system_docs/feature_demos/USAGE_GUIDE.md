# Recording a feature

Call the `record-feature-demo` skill with the feature, role and card, or use the Claude command `/record-feature-demo`. Start with the accepted story and capture the action on its test fixture. The [publisher guide](../../../scripts/feature-demos/README.md) gives the CLI entry points and prerequisites.

Pace it for a person. Each step shows a caption, holds on the screen before the action and holds on the result. Recorders do this through `scripts/feature-demos/pacing.mjs`, and the publisher refuses a new recording under 4 seconds a step. `demos.py verify --decode --pace` lists older recordings that run faster than that and need a retake.
