import { describe, expect, it, vi } from "vitest";
import { EventLog } from "./event-log.js";

describe("EventLog", () => {
  it("notifies listeners and supports unsubscribe", () => {
    const log = new EventLog();
    const listener = vi.fn();
    const off = log.on(listener);

    log.info("one");
    expect(listener).toHaveBeenCalledTimes(1);

    off();
    log.warn("two");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("respects maxEntries and getRecent limit", () => {
    const log = new EventLog(2);
    log.info("a");
    log.info("b");
    log.info("c");

    const recent = log.getRecent();
    expect(recent).toHaveLength(2);
    expect(recent[0]?.message).toBe("b");
    expect(recent[1]?.message).toBe("c");

    expect(log.getRecent(1)[0]?.message).toBe("c");
  });
});
