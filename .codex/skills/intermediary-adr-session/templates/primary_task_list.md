# {{SLUG}}: primary task list

Placed after {{ROUND}}. Phase plans: `.adr/current/{{SLUG}}/phase_N.md`, moved to
`.adr/history/{{SLUG}}/` when done. A box that carries out register items starts with their IDs
and a colon, for example `- [ ] C3: the daily URL re-check` or `- [ ] A1 to A4: index rows`.

## Every phase closes with
- The phase's tests pass, and the register tags its items done
- One commit that changes this phase's plan and no other phase's plan, so the board ties it here
- `python -B scripts/adr-intermediary/intermediary.py check {{SLUG}}` passes
- A board checkpoint on the phase's card

## Phase 1: The register
- [ ] The status pass: every session, cycle, runbook, TODO and FEATURE-REVIEW read against the code
- [ ] `register.md` written, one ID per action; README counts from `status --markdown`
- [ ] The later phases planned: every item the agent can do now named in a phase or tagged

## Sign-off
- [ ] {{APPROVER}}: "{{SLUG}} complete"
