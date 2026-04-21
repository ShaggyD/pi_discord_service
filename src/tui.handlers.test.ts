import { describe, it, expect, vi } from "vitest";
import { processEscDetach, handleCtrlR, computeSpawnWorkspace } from "./tui.handlers.js";

describe("processEscDetach", () => {
  it("arms detach when first Esc pressed", () => {
    const now = 1000;
    const res = processEscDetach(now, 0, "thread-abc");
    expect(res.detached).toBe(false);
    expect(res.newArmedUntil).toBeGreaterThan(now);
    expect(res.statusMsg).toBe("Press Esc again to detach session");
    expect(res.newSelectedId).toBe("thread-abc");
  });

  it("detaches when Esc pressed twice within timeout", () => {
    const now = 2000;
    const armedUntil = now + 500; // armed in the future
    const res = processEscDetach(now, armedUntil, "thread-xyz");
    expect(res.detached).toBe(true);
    expect(res.newArmedUntil).toBe(0);
    expect(res.statusMsg).toBe("Detached from thread-xyz");
    expect(res.newSelectedId).toBeNull();
  });

  it("no-op when no session selected", () => {
    const now = 3000;
    const res = processEscDetach(now, 0, null);
    expect(res.detached).toBe(false);
    expect(res.newSelectedId).toBeNull();
  });
});

describe("handleCtrlR", () => {
  it("triggers heartbeat and returns status message", () => {
    const heartbeat = { triggerNow: vi.fn() };
    const msg = handleCtrlR(heartbeat);
    expect(heartbeat.triggerNow).toHaveBeenCalled();
    expect(msg).toBe("Manual heartbeat sent");
  });
});

describe("computeSpawnWorkspace", () => {
  it("returns empty string for '-' override (explicit none)", () => {
    expect(computeSpawnWorkspace("-", "selected-ws")).toBe("");
  });

  it("returns selected workspace when blank", () => {
    expect(computeSpawnWorkspace("  ", "selected-ws")).toBe("selected-ws");
  });

  it("returns trimmed lowercased override when provided", () => {
    expect(computeSpawnWorkspace("  MyWS ", "selected-ws")).toBe("myws");
  });

  it("falls back to empty when nothing provided and no selected workspace", () => {
    expect(computeSpawnWorkspace("", undefined)).toBe("");
  });
});
