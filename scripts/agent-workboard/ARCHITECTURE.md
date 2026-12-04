# Agent Workboard components

| Component | Responsibility |
| --- | --- |
| Claude project settings and Codex project hooks | Forward native event JSON on stdin. The host controls trust and hook execution. |
| `board.py` | Resolve the active checkout, connect to or start its loopback service, record presence, and serve the browser client. |
| `steering.py` | Render and freeze prompts, preserve operator steering and project conventions, and publish one attributed Markdown exchange per activation. |
| `store.py` | Identify the repository by its Git common directory. Persist cards, claims, evidence and review state in the per-user SQLite database. |
| `ingest.py` and `references.py` | Read local Git, ADR and conversation evidence for this repository. An initial scan runs when the service starts. |
| `web/` | Display board and card data and send user actions to the local service. |
| `reviews.py` | Run a requested review using the selected provider and profile. An inherited review marker suppresses workboard hooks in the child process. |
| Native skills and reviewer agents | Expose board operations and read-only evidence inspection to each host. |
| `activity.py` | Discover recent Codex primary and child threads through its read-only local index, filtered to this repository's registered worktrees. Native lifecycle events and provider queue state are additional observations. |
| `card_details.py` | Keep human accountability, authorship and completion evidence independent of active claims. Publish immutable, card-specific ADR drafts in the selected checkout. |
| `install.py` and `manifest.json` | Preflight one named checkout, copy component files, merge hook registrations, and start the installed service. |

A trusted session sends its provider name, session ID and working directory to the shared entrypoint. The service tracks the checkout where the event occurred. Linked worktrees share a board. The browser and CLI read that same service. Only a user-requested review enters the review queue.

The installable files are listed in [manifest.json](manifest.json). For first startup and trust, see [HOOKS.md](HOOKS.md). For provider setup and review behavior, see [PROVIDERS.md](PROVIDERS.md).
