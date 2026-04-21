import { describe, expect, it, vi } from "vitest";
import { HeartbeatService } from "./heartbeat.js";

describe("HeartbeatService", () => {
  it("triggerNow writes heartbeat immediately", async () => {
    const sessions = {
      getOpenSessionCount: vi.fn().mockReturnValue(2),
      getKnownSessionCount: vi.fn().mockResolvedValue(3),
      getBusySessionCount: vi.fn().mockReturnValue(1),
    } as any;

    const queue = {
      getQueueDepth: vi.fn().mockReturnValue(3),
      writeHeartbeat: vi.fn(),
      getLatestHeartbeat: vi.fn().mockReturnValue(undefined),
    } as any;

    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
    const heartbeat = new HeartbeatService(30_000, sessions, queue, log);

    heartbeat.triggerNow();
    await new Promise((r) => setTimeout(r, 0));

    expect(queue.writeHeartbeat).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalled();
  });
});
