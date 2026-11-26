#!/usr/bin/env bash
# agent-stall-watch: UserPromptSubmit hook.
#
# When the prompt asks for a long autonomous session ("long autonomous", "autonomous session",
# "agentic autonomous", "long agentic", "long running session", with room for typos), this adds
# context telling the main session to start the stall watch now, with the exact command and the
# session id filled in. It says nothing when a watcher for this session is already alive.
#
# Input: the hook JSON on stdin (session_id, prompt, scratchpad_dir, ...).
# It must never block a prompt: it gives up in under a second and always exits 0.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)" || exit 0
SCRIPT="$DIR/../../skills/agent-stall-watch/scripts/stall-watch.mjs"
command -v node >/dev/null 2>&1 || exit 0
[ -f "$SCRIPT" ] || exit 0
node "$SCRIPT" --hook 2>/dev/null || true
exit 0
