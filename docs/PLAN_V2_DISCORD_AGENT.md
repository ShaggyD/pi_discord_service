# Discord Pi Service V2 Plan (Kimaki-style)

Status legend: `[ ] todo` `[~] in progress` `[x] done`

## Goals

1. Improve UX: shorter slash commands, richer buttons/dropdowns, guided responses with custom fallback.
2. Improve operations: heartbeat, health visibility, open session stats.
3. Add orchestration primitives: workspace-level agents + SQLite queue for cross-workspace messaging.
4. Keep safety: runaway limits (timeout + max steps), mention gating controls, safe defaults.

---

## Phase A — Command and interaction UX

- [~] Rename slash commands to remove `pi-` prefix (`/ask`, `/status`, `/model`, `/new`, `/abort`, `/mentions`, `/whoami`).
- [ ] Keep temporary aliases for backward compatibility (one release).
- [~] Add richer interaction components:
  - [~] Parse model-provided suggestion payloads.
  - [~] Render yes/no buttons and dropdown options.
  - [~] Always render `Custom response` path.
  - [ ] Add `Skip suggestions` quick action.
- [ ] Add lightweight permission guard so only original asker can use buttons (configurable).

---

## Phase B — Guided response protocol

- [~] Add appended instruction context so the model can optionally emit a structured UI suggestion block.
- [~] Define stable schema for guided prompts:
  - `question`
  - `kind: yes_no | single_choice`
  - `options[]`
  - `allowCustom`
- [ ] Add telemetry: how often suggested UI is emitted/used/skipped.
- [ ] Add hard caps: max options, max label length, TTL for interaction payloads.

---

## Phase C — Heartbeat and health

- [~] Add heartbeat loop with interval config.
- [~] Persist heartbeat snapshots to SQLite.
- [~] Add `/health` command output:
  - open sessions
  - busy sessions
  - last heartbeat time
  - time until next heartbeat
  - queue depth
- [ ] Add degraded status if heartbeat is stale or repeated run failures.

---

## Phase D — SQLite queue + cross-workspace messaging

- [~] Add SQLite queue schema and repository.
- [~] Add enqueue/claim/complete/fail operations.
- [ ] Add worker loop for processing queued cross-workspace messages.
- [ ] Add slash commands:
  - `/agent-send workspace:<name> prompt:<text>`
  - `/agent-broadcast workspaces:<csv> prompt:<text>`
  - `/agent-inbox`
- [ ] Add dead-letter handling for repeatedly failing messages.

---

## Phase E — Workspace agents

- [ ] Formalize `WorkspaceAgent` abstraction:
  - workspace metadata
  - session runtime
  - policy (tools/model/mentions)
  - memory profile
- [ ] Add workspace registry storage + ACL.
- [ ] Add `/workspace set/show/list/clear`.
- [ ] Route each conversation to one workspace agent.

---

## Phase F — Memory and scheduling

- [ ] Add scheduler table in SQLite (`cron_expr`, workspace, prompt, destination channel).
- [ ] Add scheduler runner + `run-now` command.
- [ ] Add cross-session memory summary per workspace + per user.
- [ ] Add memory control commands (`/memory show/forget/pin`).

---

## Immediate implementation slice (this pass)

- [~] V2 planning document with actionable TODOs.
- [~] Start implementing:
  - [~] command rename foundation
  - [~] guided UI suggestions + custom fallback
  - [~] SQLite queue + heartbeat persistence
  - [~] `/health` command with sessions + next heartbeat ETA
