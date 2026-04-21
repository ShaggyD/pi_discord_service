import { describe, expect, it, vi } from "vitest";
import { QueueWorker } from "./queue-worker.js";
import type { QueueMessage } from "./sqlite-queue.js";

function makeMessage(partial: Partial<QueueMessage>): QueueMessage {
  return {
    id: 1,
    from_workspace: "main",
    to_workspace: "alpha",
    message_type: "workspace_prompt",
    payload_json: JSON.stringify({ prompt: "hi" }),
    status: "processing",
    attempts: 0,
    available_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    claimed_at: null,
    completed_at: null,
    error: null,
    ...partial,
  };
}

describe("QueueWorker", () => {
  it("completes workspace_prompt on success", async () => {
    const queue = {
      recoverStaleProcessing: vi.fn().mockReturnValue(0),
      claimDue: vi.fn().mockReturnValue([makeMessage({ id: 42 })]),
      complete: vi.fn(),
      fail: vi.fn(),
      markFailed: vi.fn(),
    } as any;
    const sessions = {
      runWorkspacePrompt: vi.fn().mockResolvedValue({ text: "done" }),
    } as any;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;

    const worker = new QueueWorker(queue, sessions, log, 1000, 5, 3);
    await (worker as any).tick();

    expect(sessions.runWorkspacePrompt).toHaveBeenCalled();
    expect(queue.complete).toHaveBeenCalledWith(42);
    expect(queue.fail).not.toHaveBeenCalled();
  });

  it("retries on failure before max attempts", async () => {
    const queue = {
      recoverStaleProcessing: vi.fn().mockReturnValue(0),
      claimDue: vi.fn().mockReturnValue([makeMessage({ attempts: 1 })]),
      complete: vi.fn(),
      fail: vi.fn(),
      markFailed: vi.fn(),
    } as any;
    const sessions = {
      runWorkspacePrompt: vi.fn().mockRejectedValue(new Error("boom")),
    } as any;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;

    const worker = new QueueWorker(queue, sessions, log, 1000, 5, 5);
    await (worker as any).tick();

    expect(queue.fail).toHaveBeenCalled();
    expect(queue.markFailed).not.toHaveBeenCalled();
  });

  it("marks failed when attempts exceed threshold", async () => {
    const queue = {
      recoverStaleProcessing: vi.fn().mockReturnValue(0),
      claimDue: vi.fn().mockReturnValue([makeMessage({ attempts: 5 })]),
      complete: vi.fn(),
      fail: vi.fn(),
      markFailed: vi.fn(),
    } as any;
    const sessions = {
      runWorkspacePrompt: vi.fn().mockRejectedValue(new Error("boom")),
    } as any;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;

    const worker = new QueueWorker(queue, sessions, log, 1000, 5, 5);
    await (worker as any).tick();

    expect(queue.markFailed).toHaveBeenCalled();
    expect(queue.fail).not.toHaveBeenCalled();
  });
});
