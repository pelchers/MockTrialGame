---
name: record-feature-demo
description: Record a tested user-facing feature at feature, phase or session closeout. Publish role-specific video, steps, test evidence and Workboard card links under .demos.
---

# Record a feature demo

Use this skill when a distinct feature passes its acceptance test, when a phase closes with a user-visible change, or when someone requests a demo. A completed backend-only change belongs in the test evidence until a person can exercise it on screen.

1. Identify the story, acting role, exact card ID, source revision or working state, and passing test. Compare existing entries in `.demos` with the changed behavior. If the current recording already shows the verified outcome at the pace below, link it. For a changed interaction, publish a versioned replacement and update the coverage ledger. For a retake of the same interaction (a clip `verify --pace` lists), keep the slug and publish with `--replaces <its sha256>`; the earlier take is filed in the Git directory, not deleted.
2. Use a disposable local tenant with synthetic people, documents and balances. Authenticate before filming. Keep passwords, codes, recovery materials, account tokens, session state, private documents and live provider consoles outside the frame and repository. For a sensitive input use a safe sample or pause recording for entry and explain the cut.
3. Show the state immediately before the action. Operate the real interface as the named role. Keep the important fields readable, show the processing or approval state when visible, and wait for the actual success result. Verify persistence by reopening the screen when the claim involves saved state. For a payment show the opening balance, entered amount, confirmation and changed obligation or history. Label local payment and messaging fixtures.
4. Pace it for a person watching. Every step gets an on-screen caption naming it, a hold on the screen before the action, the action at a human speed (type visibly where the typing is the point), and a hold on the result. End on the result with the caption cleared for a few seconds. The publisher refuses a new recording under 4 seconds a step. Recorders get this from `scripts/feature-demos/pacing.mjs` (`pacedStep`, `typeVisibly`, `beat`, `waitingFor`, `clearCaption`). Fill a form with `typeVisibly` and `beat` before sending it. Wrap a wait on background work in `waitingFor` so a still screen reads as waiting. Start the clip on a loaded page, never a blank tab.
5. Keep each role's point of view separate. Record only the page under test. Give every step a visible assertion. Watch the result, decode the output, then publish. A failed action stays in the test report. Check multi-role handoffs independently on each side.
6. Write titles and steps in plain text: straight quotes, no dashes, arrows or the times sign. The publisher converts them and `verify` rejects a record that still has them.
7. Run `python -B scripts/feature-demos/demos.py verify --decode --pace` and `python -B scripts/feature-demos/demos.py index`. Link the role, story, and result on the owning Workboard card. Distinguish full story coverage from individual demonstrated steps in the project coverage ledger. If an applicable role, device or provider is still unavailable, name it and keep that coverage open.

See [usage](../../../scripts/feature-demos/README.md) for publishing commands and hook behavior.
