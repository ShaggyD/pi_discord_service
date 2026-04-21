import type { EventLog } from "./event-log.js";
import type { PiSessionService } from "./pi-session.js";
import { SQLiteQueue } from "./sqlite-queue.js";

export interface HealthSnapshot {
  openSessions: number;
  busySessions: number;
  queueDepth: number;
  lastHeartbeatAt?: string;
  nextHeartbeatAt: string;
  msUntilNextHeartbeat: number;
}

export class HeartbeatService {
  private readonly serviceName = "pi-discord-service";
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastHeartbeatAt: string | undefined;
  private nextHeartbeatAt: string;

  constructor(
    private readonly intervalMs: number,
    private readonly sessions: PiSessionService,
    private readonly queue: SQLiteQueue,
    private readonly log: EventLog,
  ) {
    this.nextHeartbeatAt = new Date(Date.now() + this.intervalMs).toISOString();
  }

  start(): void {
    void this.writeHeartbeat();
    this.timer = setInterval(() => {
      void this.writeHeartbeat();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  triggerNow(): void {
    void this.writeHeartbeat();
  }

  getHealthSnapshot(): HealthSnapshot {
    const latest = this.queue.getLatestHeartbeat(this.serviceName);
    const next = latest?.next_heartbeat_at ?? this.nextHeartbeatAt;
    return {
      openSessions: latest?.open_sessions ?? this.sessions.getOpenSessionCount(),
      busySessions: latest?.busy_sessions ?? this.sessions.getBusySessionCount(),
      queueDepth: latest?.queue_depth ?? this.queue.getQueueDepth(),
      lastHeartbeatAt: latest?.ts ?? this.lastHeartbeatAt,
      nextHeartbeatAt: next,
      msUntilNextHeartbeat: Math.max(0, new Date(next).getTime() - Date.now()),
    };
  }

  private async writeHeartbeat(): Promise<void> {
    const openInMemory = this.sessions.getOpenSessionCount();
    const openKnown = await this.sessions.getKnownSessionCount().catch(() => openInMemory);
    const openSessions = Math.max(openInMemory, openKnown);
    const busySessions = this.sessions.getBusySessionCount();
    const queueDepth = this.queue.getQueueDepth();

    const now = new Date();
    const next = new Date(now.getTime() + this.intervalMs).toISOString();
    this.queue.writeHeartbeat(this.serviceName, {
      openSessions,
      busySessions,
      queueDepth,
      nextHeartbeatAt: next,
    });

    this.lastHeartbeatAt = now.toISOString();
    this.nextHeartbeatAt = next;
    this.log.info(`Heartbeat open=${openSessions} busy=${busySessions} queue=${queueDepth}`);
  }
}
