# The intermediary ADR session standard

An intermediary session sits between two review rounds. It is opened only when someone asks for
a status pass over the whole ADR ("what's left, sorted by kind"). It writes down every open
action in one register, gives each a short ID and a kind, and then carries out, as ordinary
phases, the items the agent can do without anyone. Everything else stays in the register with
its owner, so the next round starts from a list instead of from memory.

The first one is `INTERMEDIARY_AFTER_v16` (2026-12-27), opened after cycle v16.

## When to open one

- On request only. The usual trigger is a request after a review round to assess where the ADR
  stands and sort what is left (code, outside connections, testing, decisions, and so on).
- After a review round: an evaluate cycle, the full site audit, a hardening walk, the
  production readiness pass. It never replaces the next cycle and never runs on a schedule.
- Not for a single bug or a single question. Those go to the next cycle or the hardening loop.

## The name

`INTERMEDIARY_AFTER_<round>`, and `_2`, `_3` for more than one after the same round.

| Round | Tag | Example |
|---|---|---|
| An evaluate cycle | `v16` | `INTERMEDIARY_AFTER_v16` |
| A numbered session | `S15` | `INTERMEDIARY_AFTER_S15` |
| The full site audit | `AUDIT` | `INTERMEDIARY_AFTER_AUDIT` |
| Production readiness | `READINESS` | `INTERMEDIARY_AFTER_READINESS_2` |

The name carries its placement. It has no session number, so it never takes the next domain
session's number, and the board sorts every intermediary session together, in order.

## Files

```
.adr/orchestration/INTERMEDIARY_AFTER_<round>/
  README.md              placement, trigger, status, the counts table
  register.md            every open action, one ID each
  primary_task_list.md   the phases that carry out the agent's items, and the sign-off
  notes.md               decisions (D1...) and questions (Q1...)
.adr/current/INTERMEDIARY_AFTER_<round>/phase_N.md    while a phase is open
.adr/history/INTERMEDIARY_AFTER_<round>/phase_N.md    once it is done
```

`python -B scripts/adr-intermediary/intermediary.py new --after <round> --trigger "<request>"`
writes all of them from the templates, adds phase 1's plan, and puts the session's row in
`.adr/README.md` straight after its round's row.

### README.md

The first lines are fixed, because the checker reads them:

```
Placed after: <the round's session folder>
Trigger: "<the request, word for word>" (<date>)
Status: <one line>
Next round: <the session opened after it, or "not opened">
```

The counts table comes from `intermediary.py status <slug> --markdown`. When the table is
there, the checker compares it with the register, so it cannot go stale.

## The register

Nine sections, always these, in this order. The letter is the start of every ID in the section.

| Letter | Section heading | Who acts |
|---|---|---|
| C | Code the agent can do now | the agent |
| W | Code that waits on a call | the owner decides, the agent builds |
| D | Calls with nothing to build | the owner |
| X | Outside connections | the owner |
| L | Legal | a lawyer |
| S | Server and deploy steps | the owner, the agent where marked |
| T | Testing never run | by what unlocks it |
| R | Sign-offs and recordings | the owner |
| A | ADR records that disagree with the code | the agent |

A section heading is written `## <heading> (<letter>)`, for example
`## Outside connections (X)`. An empty section says `None yet.`

Each item is one list line that starts with its ID, then the action, then where it came from:

```
- C3. A daily re-check of live partner URLs, flagging after two failures (session 6 Q4).
- C13. Small limits accepted with reasons:
  - C13a. A signed-in "not found" page carries the noindex tag up to three times (v7).
```

- IDs are numbered from 1 in each section. Sub-items take a letter (`C13a`) and count under
  their parent.
- Testing items sit under `### <what unlocks them>` headings. The group whose heading starts
  with "Can run now" is the agent's.
- Every item was checked against later rounds and the code before it was written. A question a
  later round already answered is not open and does not go in.
- When an item moves, tag the end of its line: `[done: phase 3]`, `[deferred: why]`,
  `[dropped: why]` or `[moved: where]`. An untagged item is open. Items are never deleted.

The agent's items are C, A and the "Can run now" tests. Each one must be named in a phase of the
task list or tagged deferred or dropped with a reason. The checker enforces this.

## The task list

```
## Every phase closes with
- ...

## Phase 1: The register
- [ ] ...

## Phase 2: <name>
- [ ] A1 to A17: the ADR records that disagree with the code

## Sign-off
- [ ] Luke: "INTERMEDIARY_AFTER_v16 complete"
```

- Phase 1 is always the register: the status pass, written and checked.
- A box that carries out register items starts with their IDs and a colon. `C1, C4: ...`,
  `A1 to A5: ...` and `C13a to C13g: ...` all work. Every ID named must be in the register.
- Group phases by the code they touch, so a phase's edit scope stays small.
- The last phase is validation and close: the full test suites, the register's tags, the
  README counts, FEATURE-REVIEW and TODO.
- Phases only, no gates. The sign-off phrase is `"<slug> complete"`.

## Phase plans

Same lifecycle as any ADR phase: write `phase_N.md` in `current/` before starting, move it to
`history/` when done. The first lines:

```
# Phase N: <name>

Phase: phase_N
Session: INTERMEDIARY_AFTER_<round>
Date: <date>
Owner: <agent>
Status: planned | in progress | done (YYYY-MM-DD)
```

Then `## Goal`, `## Items` (the register IDs), `## Edit scope` (one backticked path per line),
`## Plan` and, when done, `## Result`.

## Working with the Agent Workboard

The board reads ADR sessions itself (`scripts/agent-workboard/ingest.py`). These rules make an
intermediary session read correctly there; `intermediary.py check` runs the board's own ingest
code and fails if they are broken.

1. Phase headings and plan names follow the board's phase pattern (`## Phase N: name`,
   `phase_N.md`), so each phase is the card `adr:<slug>:phase-N`, and the sign-off is
   `adr:<slug>:sign-off`.
2. Status words map to board stages: `planned` is Ready, `in progress` is Working,
   `done (date)` is Passed with that completion date. A plan in `history/` must say done; one in
   `current/` must not.
3. `## Edit scope` in a current plan becomes the card's owned paths. Claim the card before
   working (`board.py claim adr:<slug>:phase-N --owner claude:<session>`); the board then refuses
   another agent that wants the same paths. Checkpoint at close, then release.
4. The board ties a commit to a phase by its subject only for numbered sessions
   ("ADR Session N Phase M"). For an intermediary session it ties a commit by the ADR files the
   commit changes: a commit that changes exactly one phase's plan or review goes on that phase's
   card. So each phase's commit changes its own `phase_N.md` and no other phase's plan. Subject:
   `ADR INTERMEDIARY_AFTER_<round> phase N: <what>`. `check --commits` counts what the board tied
   and warns about a commit named for the session that landed on no card.
   - When a phase has to change another session's phase plans (moving finished plans to
     `history/`, say), commit each of those plans on its own, so each commit lands on that
     plan's own card, and keep them out of the phase's closing commit. (Found in this session's
     phase 2: one commit moving six plans would have been tied to nothing.)
   - While a file is uncommitted and a current plan names its exact path, the board also ties
     older commits that changed that file to the plan's card. That view moves with the working
     tree; `check --commits` counts against what is committed.
5. The "Every phase closes with" bullets are copied by the board into every phase card's
   criteria, so write them as checks a reviewer can run.
6. Chat-history entries name the slug, which links the chat to the session on the board.
7. `.claude/skills/adr-setup/SKILL.md` is installed by the board's release (it is in
   `scripts/agent-workboard/manifest.json`), so a release replaces it. This standard therefore
   lives in its own skill, and adr-setup points to it from `references/conventions.md`, which the
   release leaves alone.

## Recordings

A phase that changes what someone sees records its demo at close, or backlogs it for the local
model, under the `record-feature-demo` skill. The phase's task list then carries the usual line:
`- [x] Demo videos recorded (.adr/demo-ledger.md)` or
`- [ ] Demo videos: N pending local model (.adr/demo-ledger.md)`.

## Closing

- Every phase in `history/` with `done (date)`; the agent's items tagged; README counts from
  `status --markdown`; `check` clean.
- `.adr/README.md` row updated; FEATURE-REVIEW progress log and TODO updated.
- Report to the owner once at the end, then wait for the sign-off phrase.
- The open W, D, X, L, S, T and R items are the next round's input. A later intermediary
  session can copy them forward: `new --after <round> --carry <this slug>`.
