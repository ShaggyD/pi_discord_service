# Pi Discord Service

A Discord bot wrapper around the Pi SDK with per-conversation sessions, streaming responses, slash controls, persistence, heartbeat health, and runaway execution guards.

## Implemented

- Per-conversation Pi session mapping (DM, thread, or channel-scoped)
- Mention gating policy per conversation (`/mentions`)
- Streaming response edits in Discord for message-driven prompts
- Slash commands:
  - `/new`
  - `/abort`
  - `/model model:provider/model-id`
  - `/status`
  - `/mentions required:true|false`
  - `/ask prompt:<text>`
  - `/workspace create|list|bind|show|unbind|delete`
  - `/health`
  - `/whoami`
- Optional guided response UI from model output:
  - `ui-prompt` fenced block in assistant output
  - rendered as yes/no buttons or choice dropdown
  - always includes `Custom response` modal when allowed
- Discord message attachments support:
  - image attachments are sent as model image inputs
  - CSV attachments are summarized with row/column/header/sample previews
  - XLSX attachments are summarized per sheet with row/column/header/sample previews
  - DOCX/PDF attachments are text-extracted and appended as context
  - text/code attachments are appended as prompt file context
- Persistence + restart recovery:
  - conversation → session file mapping in `.data/state.json`
  - Pi session history persisted via `SessionManager`
- Safety guardrails for runaway execution:
  - max run timeout (`PI_RUN_TIMEOUT_MS`)
  - max LLM steps/turns (`PI_MAX_STEPS`)
  - automatic `session.abort()` when limits are exceeded
- Service heartbeat persisted to SQLite (`PI_QUEUE_DB_FILE`)
- Discord command registration state persisted in SQLite (skips unchanged re-registration on restart)
- Service TUI for logs + control:
  - dashboard/logs/session inspector views
  - session inspector split-pane: conversation on left, session activity/logs on right
  - live health with human-readable **Heart Beat** timestamp + next interval
  - keyboard shortcuts: `Ctrl+H` dashboard, `Ctrl+L` logs, `Ctrl+J` session view, `↑/↓` or `j/k` select session, `i` input mode, `Esc` cancel input, `Enter/Ctrl+Enter` send, `Shift+Enter` newline, `Ctrl+A` abort selected, `Ctrl+R` refresh, `Ctrl+C` exit
  - input mode attachment commands: `/img <paths...>`, `/file <paths...>`, `/clearimg`, `/clearfile`, `/clearattach`
  - path parsing supports quoted paths and escaped spaces (useful for paste/drag-drop style paths)

## Setup

1. Install deps:

```bash
npm install
```

2. Configure env:

```bash
cp .env.example .env
# fill required values
```

3. Run:

```bash
npm run dev
```

## Notes

- The bot currently uses **read-only Pi tools** (`read`, `grep`, `find`, `ls`) for safer public usage.
- If a run is already active in a conversation, new prompts return a busy message.
- `Message Content Intent` should be enabled in Discord Developer Portal for reliable message-triggered flows.

## Next

- workspace registry + ACL
- scheduler/cron commands per workspace
- queue worker for cross-workspace agent messaging
- richer Discord component UX + telemetry
