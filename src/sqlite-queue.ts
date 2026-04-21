import fs from "fs-extra";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface QueueMessage {
  id: number;
  from_workspace: string;
  to_workspace: string;
  message_type: string;
  payload_json: string;
  status: "pending" | "processing" | "done" | "failed";
  attempts: number;
  available_at: string;
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  error: string | null;
}

export interface ListQueueMessagesOptions {
  workspace?: string;
  statuses?: Array<QueueMessage["status"]>;
  limit?: number;
}

export class SQLiteQueue {
  private readonly db: DatabaseSync;

  constructor(private readonly dbFile: string) {
    fs.ensureDirSync(path.dirname(dbFile));
    this.db = new DatabaseSync(dbFile);
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec("PRAGMA busy_timeout=3000;");
    this.init();
  }

  enqueue(fromWorkspace: string, toWorkspace: string, messageType: string, payload: unknown): number {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO queue_messages (
        from_workspace, to_workspace, message_type, payload_json, status, attempts, available_at, created_at
      ) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)
    `);
    const res = stmt.run(fromWorkspace, toWorkspace, messageType, JSON.stringify(payload), now, now);
    return Number(res.lastInsertRowid);
  }

  claimDue(limit = 10): QueueMessage[] {
    const now = new Date().toISOString();
    const ids = this.db.prepare(`
      SELECT id
      FROM queue_messages
      WHERE status = 'pending' AND available_at <= ?
      ORDER BY created_at ASC
      LIMIT ?
    `).all(now, limit) as Array<{ id: number }>;

    const claimed: QueueMessage[] = [];
    const claimStmt = this.db.prepare(`
      UPDATE queue_messages
      SET status = 'processing', claimed_at = ?, attempts = attempts + 1
      WHERE id = ? AND status = 'pending'
    `);

    const getStmt = this.db.prepare(`SELECT * FROM queue_messages WHERE id = ?`);

    for (const row of ids) {
      const result = claimStmt.run(now, row.id);
      if (result.changes > 0) {
        claimed.push(getStmt.get(row.id) as unknown as QueueMessage);
      }
    }

    return claimed;
  }

  recoverStaleProcessing(leaseTimeoutMs = 10 * 60 * 1000): number {
    const cutoff = new Date(Date.now() - leaseTimeoutMs).toISOString();
    const now = new Date().toISOString();
    const res = this.db.prepare(`
      UPDATE queue_messages
      SET status = 'pending', available_at = ?, claimed_at = NULL, error = COALESCE(error, 'lease timeout recovery')
      WHERE status = 'processing' AND claimed_at IS NOT NULL AND claimed_at <= ?
    `).run(now, cutoff);
    return Number(res.changes ?? 0);
  }

  complete(id: number): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE queue_messages
      SET status = 'done', completed_at = ?, error = NULL
      WHERE id = ? AND status = 'processing'
    `).run(now, id);
  }

  // Ack is like complete but only succeeds if the message is currently processing.
  // Returns true if a row was updated, false otherwise.
  ack(id: number): boolean {
    const now = new Date().toISOString();
    const res = this.db.prepare(`
      UPDATE queue_messages
      SET status = 'done', completed_at = ?, error = NULL
      WHERE id = ? AND status = 'processing'
    `).run(now, id);
    return res.changes > 0;
  }

  // Retry will requeue a message back to pending and set available_at in the future.
  // It works for messages in any status (processing, failed, done, pending) but will
  // update attempts only when transitioning from processing to pending.
  retry(id: number, retryDelayMs = 15000): void {
    const availableAt = new Date(Date.now() + retryDelayMs).toISOString();
    // If currently processing, increment attempts (claim increments attempts when claiming,
    // but a retry from processing should reflect another attempt). For simplicity we always
    // leave attempts as-is but reset status and available_at.
    this.db.prepare(`
      UPDATE queue_messages
      SET status = 'pending', error = NULL, available_at = ?, completed_at = NULL
      WHERE id = ?
    `).run(availableAt, id);
  }

  fail(id: number, error: string, retryDelayMs = 15000): void {
    const availableAt = new Date(Date.now() + retryDelayMs).toISOString();
    this.db.prepare(`
      UPDATE queue_messages
      SET status = 'pending', error = ?, available_at = ?
      WHERE id = ? AND status = 'processing'
    `).run(error.slice(0, 1000), availableAt, id);
  }

  markFailed(id: number, error: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE queue_messages
      SET status = 'failed', completed_at = ?, error = ?
      WHERE id = ? AND status = 'processing'
    `).run(now, error.slice(0, 1000), id);
  }

  listMessages(options?: ListQueueMessagesOptions): QueueMessage[] {
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const where: string[] = [];
    const params: any[] = [];

    if (options?.workspace) {
      where.push("to_workspace = ?");
      params.push(options.workspace);
    }

    if (options?.statuses?.length) {
      where.push(`status IN (${options.statuses.map(() => "?").join(",")})`);
      params.push(...options.statuses);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    return this.db.prepare(`
      SELECT *
      FROM queue_messages
      ${whereSql}
      ORDER BY created_at DESC
      LIMIT ?
    `).all(...params, limit) as unknown as QueueMessage[];
  }

  getQueueDepth(): number {
    const row = this.db.prepare(`
      SELECT COUNT(*) as count
      FROM queue_messages
      WHERE status IN ('pending', 'processing')
    `).get() as { count: number };
    return row.count;
  }

  getStatusCounts(): { pending: number; processing: number; done: number; failed: number } {
    const rows = this.db.prepare(`
      SELECT status, COUNT(*) as count
      FROM queue_messages
      GROUP BY status
    `).all() as Array<{ status: QueueMessage["status"]; count: number }>;

    const counts = { pending: 0, processing: 0, done: 0, failed: 0 };
    for (const row of rows) {
      counts[row.status] = row.count;
    }
    return counts;
  }

  writeHeartbeat(serviceName: string, payload: {
    openSessions: number;
    busySessions: number;
    queueDepth: number;
    nextHeartbeatAt: string;
  }): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO heartbeats(service_name, ts, open_sessions, busy_sessions, queue_depth, next_heartbeat_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(serviceName, now, payload.openSessions, payload.busySessions, payload.queueDepth, payload.nextHeartbeatAt);

    this.db.prepare(`
      DELETE FROM heartbeats
      WHERE id NOT IN (
        SELECT id FROM heartbeats WHERE service_name = ? ORDER BY ts DESC LIMIT 200
      )
    `).run(serviceName);
  }

  getLatestHeartbeat(serviceName: string): {
    ts: string;
    open_sessions: number;
    busy_sessions: number;
    queue_depth: number;
    next_heartbeat_at: string;
  } | undefined {
    return this.db.prepare(`
      SELECT ts, open_sessions, busy_sessions, queue_depth, next_heartbeat_at
      FROM heartbeats
      WHERE service_name = ?
      ORDER BY ts DESC
      LIMIT 1
    `).get(serviceName) as any;
  }

  private init(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS queue_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_workspace TEXT NOT NULL,
        to_workspace TEXT NOT NULL,
        message_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        claimed_at TEXT,
        completed_at TEXT,
        error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_queue_messages_status_available
      ON queue_messages(status, available_at);

      CREATE TABLE IF NOT EXISTS heartbeats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service_name TEXT NOT NULL,
        ts TEXT NOT NULL,
        open_sessions INTEGER NOT NULL,
        busy_sessions INTEGER NOT NULL,
        queue_depth INTEGER NOT NULL,
        next_heartbeat_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_heartbeats_service_ts
      ON heartbeats(service_name, ts DESC);

      CREATE TABLE IF NOT EXISTS service_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  getConfig(key: string): string | undefined {
    const row = this.db.prepare(`SELECT value FROM service_config WHERE key = ?`).get(key) as { value: string } | undefined;
    return row?.value;
  }

  setConfig(key: string, value: string): void {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO service_config(key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, value, now);
  }
}
