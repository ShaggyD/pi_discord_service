import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SQLiteQueue } from "./sqlite-queue.js";

const tempDirs: string[] = [];

function makeQueue() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-queue-test-"));
  tempDirs.push(dir);
  return new SQLiteQueue(path.join(dir, "queue.db"));
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.remove(d)));
});

describe("SQLiteQueue", () => {
  it("enqueues, claims and completes messages", () => {
    const q = makeQueue();
    const id = q.enqueue("main", "alpha", "workspace_prompt", { prompt: "hi" });

    const claimed = q.claimDue(10);
    expect(claimed.length).toBe(1);
    expect(claimed[0]?.id).toBe(id);
    expect(claimed[0]?.status).toBe("processing");

    q.complete(id);

    const rows = q.listMessages({ statuses: ["done"], limit: 10 });
    expect(rows.some((r) => r.id === id && r.status === "done")).toBe(true);
  });

  it("can mark failed and filter by workspace", () => {
    const q = makeQueue();
    const id = q.enqueue("main", "alpha", "workspace_prompt", { prompt: "hi" });
    q.claimDue(1);
    q.markFailed(id, "boom");

    const failed = q.listMessages({ workspace: "alpha", statuses: ["failed"], limit: 10 });
    expect(failed).toHaveLength(1);
    expect(failed[0]?.error).toContain("boom");
  });

  it("returns queue status counts", () => {
    const q = makeQueue();
    const a = q.enqueue("main", "alpha", "workspace_prompt", { prompt: "a" });
    const b = q.enqueue("main", "beta", "workspace_prompt", { prompt: "b" });

    q.claimDue(1);
    q.markFailed(a, "boom");

    q.claimDue(1);
    q.complete(b);

    const counts = q.getStatusCounts();
    expect(counts.failed).toBeGreaterThanOrEqual(1);
    expect(counts.done).toBeGreaterThanOrEqual(1);
  });

  it("does not mutate terminal rows via complete/fail/markFailed", () => {
    const q = makeQueue();
    const id = q.enqueue("main", "alpha", "workspace_prompt", { prompt: "hi" });
    q.claimDue(1);
    q.complete(id);

    q.fail(id, "later", 0);
    q.markFailed(id, "nope");

    const done = q.listMessages({ statuses: ["done"], limit: 10 }).find((r) => r.id === id);
    expect(done?.status).toBe("done");
  });

  it("recovers stale processing leases", async () => {
    const q = makeQueue();
    const id = q.enqueue("main", "lease", "workspace_prompt", { prompt: "lease-test" });
    q.claimDue(1);

    // wait long enough so a tiny lease timeout marks this stale
    await new Promise((r) => setTimeout(r, 5));
    const recovered = q.recoverStaleProcessing(1);
    expect(recovered).toBeGreaterThanOrEqual(1);

    const pending = q.listMessages({ statuses: ["pending"], limit: 20 });
    expect(pending.some((r) => r.id === id)).toBe(true);
  });

  it("acknowledges and retries messages correctly", () => {
    const q = makeQueue();
    // enqueue and claim
    const id = q.enqueue("main", "beta", "task", { foo: 1 });
    const claimed = q.claimDue(1);
    expect(claimed.length).toBe(1);
    expect(claimed[0]?.status).toBe("processing");

    // ack should succeed only when processing
    const acked = q.ack(id);
    expect(acked).toBe(true);
    const done = q.listMessages({ statuses: ["done"], limit: 10 });
    expect(done.some((r) => r.id === id)).toBe(true);

    // retry a done message: should move it back to pending and clear completed_at
    q.retry(id, 0);
    const pending = q.listMessages({ statuses: ["pending"], limit: 10 });
    expect(pending.some((r) => r.id === id)).toBe(true);

    // claim again and simulate failure with retry delay
    const claimed2 = q.claimDue(1);
    expect(claimed2.length).toBe(1);
    q.fail(id, "temporary", 1);
    const pendingSoon = q.listMessages({ statuses: ["pending"], limit: 10 });
    expect(pendingSoon.some((r) => r.id === id)).toBe(true);
  });
});
