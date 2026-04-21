# Workspace Agent Architecture (Kimaki-style)

_Last updated: 2026-04-16_

## Goal
Enable workspace-scoped agent runtimes and allow the main agent (Discord conversation runtime) to dispatch work to workspace agents and receive responses via durable queue processing.

## Core Components

## 1) WorkspaceAgentOrchestrator
**File:** `src/workspace-agent-orchestrator.ts`

Responsibilities:
- Validate dispatch requests (`workspace`, `prompt`, source thread metadata)
- Build and enqueue normalized message envelopes
- Handle single send and broadcast workflows
- Provide correlation IDs for multi-workspace fanout

## 2) QueueWorker
**File:** `src/queue-worker.ts`

Responsibilities:
- Poll and claim due messages from SQLite queue
- Execute delivery into target workspace runtime/session
- Complete/fail with retry/backoff policy
- Mark dead-letter after retry budget exhausted
- Recover expired processing leases

## 3) InboxService
**File:** `src/agent-inbox.ts`

Responsibilities:
- Query pending/processing/failed/done messages for Discord and TUI
- Provide lightweight details projection (status, attempts, error, age)
- Support ack/retry actions

## 4) PiSession workspace-runtime bridge
**File:** `src/pi-session.ts`

Additions:
- Deterministic workspace agent runtime identity (e.g. `workspace-agent:<name>`)
- Methods to run prompt in workspace runtime context
- Workspace policy hooks (model/tools/mentions) for runtime creation

## 5) Discord command surface
**File:** `src/discord-bot.ts`

Commands:
- `/agent-send workspace:<name> prompt:<text> [reply_here]`
- `/agent-broadcast workspaces:<csv> prompt:<text> [reply_mode]`
- `/agent-inbox [workspace] [status] [limit]`

Interaction actions:
- Retry failed
- Ack/hide
- Open details

## 6) Bootstrap
**File:** `src/index.ts`

- Construct orchestrator + queue worker + inbox service
- Start/stop worker with process lifecycle

---

## Queue/Data Model Additions (`src/sqlite-queue.ts`)

Extend `queue_messages` envelope metadata:
- `correlation_id TEXT`
- `origin_thread_id TEXT`
- `origin_channel_id TEXT`
- `origin_user_id TEXT`
- `reply_thread_id TEXT`
- `priority INTEGER DEFAULT 0`
- `lease_expires_at TEXT`
- `max_attempts INTEGER DEFAULT 5`
- `dead_letter_at TEXT`
- `last_error_code TEXT`

Indexes:
- `(status, available_at, priority DESC, created_at)`
- `(to_workspace, status, created_at)`
- `(correlation_id)`

---

## Worker Processing Flow

1. `claimDue(limit)` marks pending rows as processing and sets lease
2. Validate envelope and resolve target workspace runtime
3. Dispatch prompt to workspace runtime via PiSession bridge
4. On success: mark complete and optionally enqueue reply-to-origin event
5. On failure:
   - attempts < max_attempts: requeue with backoff
   - otherwise: dead-letter mark
6. Lease recovery returns abandoned processing rows to pending

---

## Delivery Semantics

- At-least-once processing with idempotency hints via correlation/message IDs
- Retries with bounded attempts
- Operator visibility for failed/dead-letter messages

---

## Minimal MVP Sequence

1. Queue schema extensions + repository methods
2. QueueWorker loop with retry/backoff
3. `/agent-send` + `/agent-inbox`
4. Broadcast support
5. Dead-letter inspection + retry controls
6. Scheduler integration (future phase)
