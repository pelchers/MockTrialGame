# Workboard review providers

Move a card to **Checking**, select a provider and profile, and start the check. The service claims the queued request and calls `run_review(root, config_dir, job, card)` once. Listing providers, ingesting Git history and viewing a card spend no tokens. After a quota, timeout or interrupted run, a new dispatch is a user decision.

Adapters receive the operator-confirmed text in `instructions`. The board attaches the card, profile and bounded evidence at dispatch. Return a model identifier and the substantive response through the documented JSON envelope. The caller stores that exchange, the launch attempt and the reply time, and keeps the exact input locally. A focused check can cite up to three prior review receipts for the same card. Missing evidence stays open. A custom adapter follows the same contract as the built-ins.

### Connect an existing local test or Chrome story runner

Use a per-clone `checks.json` beside the database to run your existing test, UI or user-story harness. The same driver can serve all reviewer providers. Use a trusted executable or a Python or Node interpreter with an absolute script path outside the checkout. Choose metric names from the General profile, such as `Playwright E2E`, `Triggered effects` or `Claude-in-Chrome story walk`. Supply the last metric only from a real extension-driven walkthrough. On a missing browser, account, fixture or test database, return the observed blocker.

```json
{"command":["C:/Tools/workboard-checks.exe"],"checks":["Playwright E2E","Triggered effects"],"timeout":600}
```

The service sends one JSON object on stdin with `root`, `snapshot`, `card`, `profile`, `scopes` and requested `checks`. Use the named checkout and a dedicated test environment. Run the actual suites, preserve screenshots or logs, and return a JSON object with the same `snapshot` and a `checks` mapping. Each metric supplies `status`, an `actual` observation and an `evidence` path or identifier. The service owns the shared test lock during this call. Invoke the underlying test commands directly without taking that lock a second time. The configured timeout is bounded at 30 minutes. A busy environment returns immediately with its blocked result. To remove the integration, remove the local configuration. The CDP host checks and evidence-reading provider continue to work independently.

## Built-in providers

| ID | Local requirement | Review environment |
| --- | --- | --- |
| `claude` | Claude Code with print, restricted, safe-mode and strict MCP options. Sign in with the CLI or supply its API key or OAuth token in the service environment. | Fresh print session, empty built-in tool list, no session persistence, restricted permissions and strict MCP configuration. |
| `codex` | Codex CLI with noninteractive exec, ignore-user-config, ephemeral sessions and the isolation flags used in the adapter. CLI sign-in uses the normal Codex home. | Fresh read-only exec in scratch space with approvals, shell, unified exec, computer/browser use, plugins, hooks, multi-agent tools and web search disabled. |

On Windows the dispatcher looks for a native executable and then the installed npm package's native binary or its known JavaScript entry point with Node. PowerShell and batch shims are skipped. Discovery checks the installation. Authentication and remaining quota are determined by the actual request. Older CLIs may reject isolation flags and return a blocked result.

Both CLIs receive the same bounded evidence packet on stdin. The service launches each process with `AGENT_WORKBOARD_REVIEW=1`. The native CLI's runtime metadata supplies the model where available. A failed call may have no model attribution.

## Add a trusted provider

Place `providers.json` beside `board.sqlite3` in the board's **per-user, per-repository state directory**. On Windows the default is `%LOCALAPPDATA%/AgentWorkboard/<clone hash>/`. The service's `AGENT_WORKBOARD_HOME` can change the parent directory. Keep the adapter, its configuration and its credentials outside the checkout. Restrict file permissions to the account running the service.

This example uses a locally maintained adapter for a Qwen model. Substitute your installed executable and adapter paths.

```json
{
  "providers": [
    {
      "id": "qwen",
      "label": "Qwen review",
      "command": ["C:/Python312/python.exe", "C:/WorkboardAdapters/qwen_review.py"],
      "env": ["DASHSCOPE_API_KEY"],
      "timeout": 90
    }
  ]
}
```

1. Implement the adapter as a single-request program. Read one UTF-8 JSON object from stdin, call the intended model once with its tools disabled, and write one JSON object to stdout. Use stderr for bounded diagnostics. A successful review response uses exit zero, including when its findings request changes.
2. Set the credential in the environment of the board service. The `env` list names variables the adapter receives. Do not put values in arguments or configuration. Use a stable lowercase provider ID, an absolute executable path and fixed arguments. A Python or Node interpreter takes an absolute adapter script path as its first argument.
3. Refresh the provider list and dispatch a focused review. The service caches discovery briefly. A missing executable appears unavailable. Invalid JSON configuration leaves the two built-in entries available.

The program runs as the service user and is trusted executable code. Use an adapter you control that reviews only its input. Its scratch working directory and limited environment are conveniences, not an OS sandbox for third-party binaries. The evidence packet goes to the selected provider according to that adapter's data handling arrangements.

### Use an installed model with local Ollama

Run `ollama list` to find an installed model with a 32K context window. Copy [the Python example](examples/ollama_review.py) outside the checkout into your private adapter directory. It uses Python's standard library and sends one request per confirmed review to `127.0.0.1:11434/api/chat`. It reads the model name and generation counters from Ollama's response. Review replies and citations go through Workboard's usual checks.

Add this entry to the existing `providers` array in the board's private `providers.json`. Substitute absolute paths for your Python executable and adapter copy, and use the exact installed model tag.

```json
{
  "id": "ollama-qwen",
  "label": "Local Ollama Qwen",
  "command": ["C:/Python312/python.exe", "C:/WorkboardAdapters/ollama_review.py", "--model", "qwen2.5:7b"],
  "timeout": 180
}
```

After discovery refreshes, open a card, select **Move > Checking**, choose **Local Ollama Qwen** and a review profile, then confirm the instruction with **Start check**. This adapter supports review packets. Choose a separate planner for ADR generation. Workboard records the model response and the validated verdict on the card.

For private timing receipts, append `"--runtime-dir", "C:/WorkboardAdapters/counters"` to the command after creating that directory. Each file records the input and output digests, model, token counts and nanosecond durations. `ollama ps` shows the loaded model. The example keeps it warm for two minutes between reviews. On a shared host, coordinate with other model users before running `ollama stop qwen2.5:7b`.

## Adapter protocol

Input fields are `protocol` (currently 1), `request_id`, `profile`, `title`, `instructions`, `requirements`, `sources` and `checks`. Each requirement maps an exact metric name to its expected outcome. Each source ID maps to a path or label, starting line, kind and text. Checks measured by the dispatcher have their own rows. The provider cannot overwrite them.

For example, given an excerpt under `S1` containing the quoted sentence, a focused provider might return this partial response.

```json
{
  "state": "incomplete",
  "model": "actual-model-id-from-the-provider",
  "summary": "The brief identifies the two operators. It gives no measured duplicate-work rate.",
  "metrics": [
    {
      "name": "User and problem",
      "status": "passed",
      "source": "S1",
      "quote": "Both operators independently picked up the same task three times this week.",
      "actual": "The interviews identify the operators and three instances of duplicate work."
    }
  ]
}
```

Use `passed`, `failed`, `blocked`, `not_run` or `not_applicable` for metric status. Cite an exact contiguous quote of 6 to 900 characters. A missing row, duplicate name or unsupported claim leaves the metric unverified. An explicit scope exclusion needs a source. A blocked metric can describe unavailable access. The dispatcher resolves accepted citations to paths and line numbers and returns `name`, `status`, `evidence`, `expected` and `actual` for each row. Keep provider output to 512 KiB per stream. The default time limit is 120 seconds, with 1 to 180 seconds configurable for a custom adapter.

## Interpreting a review

| Profile | Coverage |
| --- | --- |
| `general` | Build, lint, formatting, types, unit, PostgreSQL integration, Playwright, regression, CI, permissions, axe, fidelity, story guides and handoff. It also covers the live Chrome walk, triggered and refused actions, all eleven validation methods, selected card and ADR criteria, and external deferrals. |
| `ideation` | User and problem, alternatives, feasibility, success measure and experiment. |
| `ui-ux` | Fidelity, keyboard and touch interaction, visual evidence and accessibility. |
| `engineering` | Engineering checks, regressions, permissions and persistence. |
| `user-story` | Live Chrome story walk, downstream effects, refused actions and the final observed outcome. |

The eleven validation methods cover HTTP, API contracts, DOM, visible text, visual capture, console, network, performance, accessibility, database state and functional outcome. A Claude-in-Chrome sign-off needs a separately recorded walk through the user's Chrome. These headless adapters can review a walk record. A live session with the required browser access produces that record.

A verified failed metric yields `changes_requested`. A provider or required-check blocker yields `blocked`. Missing evidence, malformed answers and inconclusive results yield `incomplete`. A pass requires positive evidence for every applicable requirement. The server alone compares worktree fingerprints and decides whether a General pass can promote the card. A focused pass retains its profile and scope.

Sources include selected worktree files, the matching ADR checklist, phase and feature reports, up to three explicitly selected chat excerpts, and up to four commit references. The two latest verified checkpoint exports for the card can each supply up to 2,000 characters of worker-reported evidence. Each excerpt cites the note's first line in the project journal. The dispatcher matches the saved claimant, note, activation and checkout to the exported record. A worker report can explain an observed result. Independent test and acceptance gates still require their own evidence.

The dispatcher checks the files and quoted text, and uses the provider's judgment for the meaning and coverage of prose. Cache counts describe earlier runs. Protected files, linked paths, environment vaults, private references, binaries and oversized inputs are excluded. Common credential patterns are redacted. Supply only reviewable material in card text and documents. The text budget is 46,000 characters for file excerpts, 4,000 per ordinary excerpt, and 112 KiB for the full JSON packet. A large or missing record can leave a gate incomplete.

## CDP checks on this PC

General and engineering dispatches recognize CDP's package manifest and run two fixed checks automatically when their reviewed inputs are available.

- **CDP script unit tests** run the repository's `test:scripts` command against checked copies of its two scripts in temporary storage. The dispatcher reads TAP counts and process status. Node comes from the installed CDP toolchain or PATH.
- **CDP domain typecheck** runs CDP's installed Windows x64 TypeScript 7.0.2 compiler with the domain library's no-emit settings over the working domain sources. The runner checks the compiler and settings digests, creates its temporary compiler configuration and takes CDP's shared test lock. The result includes exit status and duration.

These live rows cover the script tests and domain compiler respectively. The dispatcher also extracts counts from existing Vitest/Turbo logs for associated packages and reads selected ADR test, Chrome and validation reports. Missing measurements remain visible. A changed host test script or unsupported compiler build needs review before its digest is updated in this module.

## Optional isolated heavy suites

For a fresh integration or Playwright run, an operator can provision a Linux container image containing the reviewed worktree, dependencies, test PostgreSQL and the test browser. Its `/workboard/checks` executable runs only named suites and uses the image's disposable test database. Pin the fully provisioned image in `runner.json` beside the board database. Use the canonical worktree path, the board dispatch fingerprint (including dirty state) and the local image's full content ID.

```json
{
  "root": "C:\\App\\CDP",
  "snapshot": "<64 lowercase hex digits from the board fingerprint>",
  "image": "sha256:<64 lowercase hex digits from the local image ID>",
  "checks": ["PostgreSQL integration", "Playwright E2E"]
}
```

The runner takes the same atomic directory lock as CDP's E2E wrapper, honors `CDP_E2E_LOCK`, and yields to an existing lock or queued waiter. Keep that location consistent across tools. The local Docker daemon starts one named container with no network, host mounts or host database URLs. It receives `APP_ENV=test`, `PGDATABASE=cdp_e2e` and the selected fixed check names. Available names are Build, Lint, Formatting, Types, Unit tests, PostgreSQL integration, Playwright E2E, Regression and axe-core. The image must already exist locally. The service does not fetch images or install dependencies.

The entry point exits zero after producing a complete JSON report, even if a suite failed. Return the image's embedded `snapshot` and a `checks` object keyed by each requested name. Each result supplies integer `exit`, `passed`, `failed`, `skipped` and a short `observation` with suite, environment and measurements. Nonzero suite exits or failures request changes. Skips or zero executed checks leave coverage incomplete. The container has 180 seconds for its run. The runner removes it before releasing the lock. If cleanup cannot be verified, the result identifies the container and retains the lock for operator recovery.

The standard CDP E2E entry point prepares a database and writes build artifacts. In this engine it belongs inside the isolated image. Host checks do not start Playwright or reset a database. Workflows launched outside the board must also honor the shared lock to serialize with other CDP runs.
