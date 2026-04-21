# TODO — Workspace Agents, Main-Agent Communication, and Project Stabilization

_Last updated: 2026-04-16_

## Scope
This plan covers:
1. Enabling **workspace agents** (kimaki-style runtime model)
2. Enabling communication from the **main agent** to workspace agent sessions
3. Applying stabilization/improvement recommendations (including Section 4 from review)
4. Building a full test matrix for reliability

> Security hardening is intentionally deprioritized per current project direction.

---

## Progress Log
- [x] Repo initialized with git (`git init`)
- [x] Workspace-gap reconnaissance completed (subagent run)
- [x] Test-matrix reconnaissance completed (subagent run)
- [x] Workstream A kickoff started
- [x] A1: `/model` command contract aligned (optional direct model + interactive provider/model selector)
- [x] A1 progress: regression tests added for provider->model select flow (`src/discord-bot.model-select.test.ts`)
- [x] A3: TUI stale-stream guard added (run-token gate) and log polling interval bug fixed
- [x] A2: Removed temporary mention debug-log noise from hot path
- [x] Workspace-agent architecture scope doc created (`docs/WORKSPACE_AGENT_ARCHITECTURE.md`)
- [x] C1 foundation: queue worker implemented + wired into service startup/shutdown
- [x] B4 foundation: `/agent-send` and `/agent-inbox` commands added
- [x] B3 foundation: worker dispatches `workspace_prompt` messages into workspace runtimes
- [x] E foundation: Vitest test harness added + first unit test suite green (`npm run test`)
- [x] D foundation: initial monolith split started (`discord` helper/command modules)
- [x] D2 foundation: TUI polling cadence split (fast tick vs slower data refresh)
- [x] D2 progress: SessionView migrated to reducer-based state handling
- [x] D1 progress: attachment text utility extraction (`src/discord/attachment-text-utils.ts`)
- [x] D1 progress: `pi-session` attachment builders extracted to `src/pi-session/attachments.ts`
- [x] E progress: additional unit/integration tests added (`queue-worker`, `attachment-text-utils`, `ui-suggestions`, `pi-session` workspace binding + /new persistence, queue ack/retry, discord message chunking, queue terminal-guard, heartbeat, model-select flow, tui handlers, agent-broadcast/inbox`) now 45 passing tests
- [x] B4 progress: `/agent-inbox` now supports ack/retry actions via `action` + `id`
- [x] D2 progress: TUI can now spawn new sessions (including optional workspace-bound spawn) from Workspaces view
- [x] D2 progress: double-ESC detach behavior added in session conversation view
- [x] D2 progress: workspace selection UX added for spawn (select existing workspace vs create flow)
- [x] D2 progress: TUI dashboard/session now uses known persisted sessions (not just in-memory handles), fixing spawned-session visibility
- [x] B4 progress: TUI inbox panel added for queue visibility (pending/processing/done/failed)
- [x] A4 progress: long Discord responses now continue across follow-up messages instead of truncating
- [x] C1 progress: queue lease-timeout recovery added (`recoverStaleProcessing`) and wired in worker tick
- [x] C1 progress: terminal-state mutation guards added (`complete/fail/markFailed` now require `processing` state)
- [x] D2 progress: Ctrl+C now exits TUI and triggers full service shutdown path
- [x] D2 progress: Ctrl+R manual heartbeat trigger added in TUI
- [x] A progress: `/health` now reports degraded when heartbeat is stale
- [x] C1 progress: heartbeat now counts known persisted sessions (manual heartbeat reflects TUI-spawned sessions)
- [x] E2 progress: integration-style tests added for `/agent-broadcast` enqueue and `/agent-inbox` ack/retry flows

## Spawned Agent Tracking
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — scoped workspace-agent orchestration design and file targets
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — identified missing workspace-agent pieces with file references
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — produced workspace/agent/TUI/persistence test matrix
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — proposed minimal Vitest setup + first high-value unit tests
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — proposed safe incremental monolith refactor order
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — drafted unit-test targets/snippets for `ui-suggestions` + `queue-worker`
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — proposed attachment parser extraction signatures
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — designed reducer migration for `SessionView`
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — drafted concrete `pi-session` unit-test strategy
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — identified next discord-bot extraction targets
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — proposed incremental `pi-session` module split plan
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — workspace create-input bug fix strategy (focus management)
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — concrete `pi-session` bind/unbind test plan
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — `/agent-broadcast` command design
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — workspace response routing callback design
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — next low-risk `discord-bot.ts` extraction map
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — `/agent-inbox` ack/retry minimal implementation plan
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — TUI session/workspace-session spawn UX flow
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — sqlite queue ack/retry method + test shape
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — minimal TUI inbox panel integration plan
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — TODO wording updates for TUI spawn requirements
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — 3-pass completion ordering for remaining work
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — full command-registration extraction module + callsite plan
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — full attachment parser extraction module + DI approach
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — integration-style inbox/broadcast test draft
- [x] `delegate` (model: `github-copilot/gpt-5-mini`) — TUI handler testing hooks + test draft
- [x] `delegate` (model: `openai-codex/gpt-5.3-codex`) — 4-wave completion plan for remaining TODOs
- [ ] _No active spawned agents currently_

---

## Current State Snapshot (as of now)

### Already implemented
- Discord bot command surface (`/new`, `/abort`, `/ask`, `/status`, `/mentions`, `/workspace`, `/health`, `/whoami`, `/help`)
- Per-thread Pi session management with timeout/max-step runaway guards
- Workspace CRUD/binding primitives (create/list/bind/show/unbind/delete)
- SQLite queue schema primitives and heartbeat persistence
- Ink TUI dashboard/session/log/workspace views
- Attachment ingestion (image/pdf/docx/csv/xlsx/text)

### Missing / partial for workspace-agent vision
- No standalone `WorkspaceAgent` abstraction/lifecycle manager
- Queue worker exists, but still missing idempotency + lease-recovery hardening
- `/agent-send`, `/agent-broadcast`, and `/agent-inbox` exist; inbox actions still missing
- Dead-letter visibility and operator tooling are partial
- No scheduler/cron-driven workspace prompts
- Workspace CRUD exists but orchestration-level runtime metadata/status API is still incomplete

---

## Workstream A — Stabilization (highest priority)

### A1. Fix model selection UX contract
- [x] Align slash schema and behavior for `/model` (provider->model interaction flow)
- [x] Remove/relax required raw `model` option if interactive flow is canonical
- [x] Add regression tests for provider/model menu flow

### A2. Persistence correctness
- [x] Add deterministic restart tests for mention/model/workspace persistence
- [x] Add `/new` preservation tests (mention/model/workspace survive reset)
- [x] Remove temporary mention debug logs once persistence is verified

### A3. TUI streaming correctness
- [ ] Add regression tests preventing duplicated streamed output
- [x] Add run-token guard in TUI session renderer (ignore stale deltas)
- [ ] Add snapshot/state tests for tab switching + session render consistency

### A4. Long Discord response continuity
- [x] Implement chunked continuation/threading for >2000 char replies
- [x] Add tests for formatting integrity across chunks

---

## Workstream B — Workspace Agents (kimaki-style runtime)

### B1. Define domain model
- [ ] Add `WorkspaceAgent` abstraction with:
  - [ ] workspace metadata
  - [ ] runtime status (idle/running/error/offline)
  - [ ] policy profile (model/tools/mentions/thinking)
  - [ ] session handle binding
- [ ] Add `WorkspaceAgentRegistry` service
- [ ] Persist workspace-agent runtime metadata (where appropriate)

### B2. Session/runtime lifecycle
- [ ] Create per-workspace runtime manager (start/stop/restart/rebind)
- [ ] Add explicit warm-up and disposal semantics
- [ ] Expose workspace runtime status API for Discord + TUI

### B3. Main agent -> workspace agent communication
- [x] Define initial message envelope (`from_workspace`, `to_workspace`, `message_type`, `payload_json`, `attempts`)
- [x] Implement enqueue API from main-agent command flow (`/agent-send`)
- [x] Implement worker delivery loop (claim/process/complete/fail)
- [x] Add response routing back to requesting thread/channel (worker notifier -> DiscordBot channel/thread post)

### B4. Command/UI surface
- [x] Add `/agent-send workspace:<name> prompt:<text>`
- [x] Add `/agent-broadcast workspaces:<csv> prompt:<text>`
- [x] Add `/agent-inbox` viewer (read-only listing)
- [x] Add ack/retry actions to `/agent-inbox`
- [x] Add TUI inbox panel for queued/processing/dead-letter messages
- [x] Add TUI action to spawn a new conversation session
- [x] Add TUI action to spawn a workspace-bound session
- [ ] Add TUI "spawn session" action: allow operators to start a live workspace session from TUI (with model/policy preview and immediate bind)
- [ ] Define TUI workspace-session-spawn requirements: workspace selection, policy/model override, initial prompt, persistence/heartbeat semantics, and UI feedback (started/failed)

### B5. Failure handling / DLQ
- [ ] Add max retry policy + exponential backoff options
- [ ] Add dead-letter storage + inspection commands
- [x] Add operator-friendly failure summaries in `/health` and TUI

---

## Workstream C — Queue Worker + Scheduler

### C1. Queue worker
- [x] Add `src/queue-worker.ts`
- [x] Start/stop worker in `src/index.ts`
- [~] Support idempotent processing and lease timeout recovery (lease recovery implemented; status-transition guards added; stronger message-level idempotency keying still pending)

### C2. Scheduler/cron
- [ ] Add scheduler table (cron expression, workspace, target channel, prompt)
- [ ] Add scheduler runner service
- [ ] Add `/schedule create|list|delete|run-now`
- [ ] Add delivery + retry semantics through queue layer

---

## Workstream D — DRY and maintainability

### D1. Break down monoliths
- [~] Split `discord-bot.ts` (~1.5k lines) into modules:
  - [x] command definitions extracted (`src/discord/base-commands.ts`)
  - [x] identity/reply formatting helpers extracted (`src/discord/message-helpers.ts`)
  - [x] command registration extraction (`src/discord/command-registration.ts`)
  - [ ] slash command handlers
  - [ ] interaction handlers (buttons/select/modals)
  - [x] attachment processors (`src/discord/attachment-parsing.ts`)
- [~] Split `pi-session.ts` into:
  - [ ] session runtime
  - [ ] workspace operations
  - [ ] model/provider selection
  - [x] prompt enrichment (files/images) extracted (`src/pi-session/attachments.ts`)

### D2. TUI architecture cleanup
- [x] Move to reducer-based state management for session view
- [x] Separate polling cadence: spinner ticks vs data refresh
- [x] Fix workspace create modal/input focus bug (fields no longer mirror typed value)
- [x] Add TUI session spawn flow (new local thread session from Workspaces panel)
- [x] Add TUI workspace-session spawn flow (spawn + optional bind in one flow)
- [x] Add double-ESC detach shortcut in Session view
- [x] Add workspace-selection-first spawn UX in Workspaces view (list selection -> spawn)
- [x] Add in-session slash commands: /model, /abort, /new, /status, /bind, /unbind, /whoami, /health, /help
- [x] Add Ctrl+D to end a session (endSession + navigate away), Ctrl+M to prefilling model command
- [x] Slash command autocomplete: type "/" to see dropdown, Tab to autocomplete, ↑↓ to navigate
- [ ] Fix session conversation hydration for previously active threads (load historical conversation when opening an existing session)
- [~] Centralize path truncation/log rendering helpers (path helper extracted; log helper pending)
- [ ] Surface TUI "spawn session" flow into reducer/actions: intention, optimistic UI state, start/failed transitions, and telemetry
- [ ] Wire TUI spawn action to workspace runtime API: validate permissions, pass model/policy overrides, return session handle and heartbeat link

### D3. Shared utility layer
- [ ] Add shared identity-resolution helper (Discord interaction/message contexts)
- [ ] Add unified response helper for ephemeral/public updates
- [ ] Add typed event names/constants to reduce stringly-typed IDs

---

## Workstream E — Test Plan (must-have)

### E1. Unit tests
- [ ] `pi-session`: mention/model/workspace/runaway/stream-callback behavior
- [x] `store`: thread/workspace persistence and corruption recovery (baseline tests added)
- [x] `sqlite-queue`: enqueue/claim/complete/fail/heartbeat retention (baseline tests added)
- [~] `queue-worker`: success/retry/dead-letter behavior (baseline tests added)
- [x] `ui-suggestions`: parsing + malformed input behavior tests added
- [x] `discord-format`: markdown normalization snapshots
- [x] `discord/attachment-text-utils`: parsing/formatting heuristics tests added

### E2. Integration tests
- [~] Slash-command routing and interaction contracts (coverage added for `/model`, `/agent-broadcast`, `/agent-inbox`)
- [x] `/model` provider->model selection flow
- [ ] Workspace CRUD + bind/unbind behavior
- [x] Restart persistence (mentions/model/workspace)
- [ ] Attachment processing success/failure paths

### E3. End-to-end tests
- [ ] Run prompt -> stream -> final output with no duplication
- [ ] Worker consumes queued messages and routes replies
- [ ] Dead-letter behavior after repeated failures
- [ ] Scheduler emits workspace tasks on schedule

### E4. TUI tests
- [ ] Tab cycle + keyboard interaction tests
- [ ] Session activity/log rendering tests
- [ ] Streaming renderer duplicate-protection tests
- [~] Spawn-session workflow tests (plain + workspace-bound) — handler-level tests added (`src/tui.handlers.test.ts`)
- [ ] Narrow terminal layout regression tests
- [ ] TUI spawn/session lifecycle tests: verify spawn UI, runtime start success/failure, handle binding, and cleanup on stop/crash
- [ ] TUI workspace-session-spawn integration tests: workspace selection, model/policy overrides, initial prompt delivery, and persistence/heartbeat validation

---

## Suggested implementation order

1. **A (stabilization)**
2. **B3 + C1 (main-agent communication + queue worker)**
3. **B1/B2 (workspace agent abstraction + lifecycle)**
4. **B4/B5 (commands/UI + DLQ)**
5. **C2 (scheduler)**
6. **D (DRY refactor)**
7. **E (complete test coverage hardening)**

---

## Definition of Done (workspace-agent initiative)
- [ ] Main agent can dispatch prompts to specific workspace agents
- [ ] Queue worker reliably processes and retries messages
- [ ] Failures are visible and recoverable (DLQ + tooling)
- [ ] Discord and TUI expose workspace-agent status and communication flows
- [ ] Restart-safe persistence validated by automated tests
- [ ] Core flows covered by unit/integration/e2e tests
