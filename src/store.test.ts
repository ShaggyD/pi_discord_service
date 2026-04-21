import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StateStore, type ThreadSessionRecord, type WorkspaceRecord } from "./store.js";

const tempDirs: string[] = [];

async function makeStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-store-test-"));
  tempDirs.push(dir);
  const file = path.join(dir, "state.json");
  const store = new StateStore(file);
  await store.init();
  return { store, file };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.remove(d)));
});

describe("StateStore", () => {
  it("upserts/reads thread records", async () => {
    const { store } = await makeStore();
    const thread: ThreadSessionRecord = {
      threadId: "t1",
      guildId: "g1",
      channelId: "c1",
      workspaceCwd: "/tmp/ws",
      mentionRequired: false,
      updatedAt: new Date().toISOString(),
    };

    await store.upsertThread(thread);
    const loaded = await store.getThread("t1");
    expect(loaded?.mentionRequired).toBe(false);

    const list = await store.listThreads();
    expect(list.map((x) => x.threadId)).toEqual(["t1"]);
  });

  it("deleting workspace clears bindings from threads", async () => {
    const { store } = await makeStore();
    const ws: WorkspaceRecord = {
      name: "alpha",
      path: "/tmp/alpha",
      updatedAt: new Date().toISOString(),
    };
    await store.upsertWorkspace(ws);

    await store.upsertThread({
      threadId: "t1",
      guildId: "g1",
      channelId: "c1",
      workspaceCwd: "/tmp/alpha",
      workspaceName: "alpha",
      updatedAt: new Date().toISOString(),
    });

    await store.deleteWorkspace("alpha");
    expect(await store.getWorkspace("alpha")).toBeUndefined();
    expect((await store.getThread("t1"))?.workspaceName).toBeUndefined();
  });
});
