import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "./config.js";
import { EventLog } from "./event-log.js";
import { PiSessionService, type ThreadIdentity } from "./pi-session.js";
import { StateStore, type ThreadSessionRecord, type WorkspaceRecord } from "./store.js";

const tempDirs: string[] = [];

async function makeHarness() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-session-test-"));
  tempDirs.push(dir);

  const stateFile = path.join(dir, "state.json");
  const workspacesDir = path.join(dir, "workspaces");

  const stateStore = new StateStore(stateFile);
  await stateStore.init();

  const config: AppConfig = {
    discordToken: "token",
    discordClientId: "client",
    discordGuildId: undefined,
    defaultModelProvider: undefined,
    defaultModelId: undefined,
    runTimeoutMs: 30_000,
    maxSteps: 6,
    stateFile,
    workspacesDir,
    messageEditIntervalMs: 500,
    registerCommandsOnBoot: false,
    queueDbFile: path.join(dir, "queue.db"),
    heartbeatIntervalMs: 30_000,
  };

  const eventLog = new EventLog();
  const service = new PiSessionService(config, stateStore, eventLog);

  return { dir, config, stateStore, eventLog, service };
}

function identity(threadId = "thread-1"): ThreadIdentity {
  return { threadId, guildId: "guild-1", channelId: "channel-1" };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.remove(d)));
});

describe("PiSessionService workspace bind/unbind", () => {
  it("bindWorkspaceByThreadId persists workspaceName/workspaceCwd and clears sessionFile", async () => {
    const { service, stateStore } = await makeHarness();

    const workspace: WorkspaceRecord = {
      name: "alpha",
      path: path.join(os.tmpdir(), "alpha-workspace"),
      updatedAt: new Date().toISOString(),
    };
    await stateStore.upsertWorkspace(workspace);

    const existing: ThreadSessionRecord = {
      threadId: "thread-1",
      guildId: "guild-1",
      channelId: "channel-1",
      workspaceCwd: "/tmp/previous",
      workspaceName: undefined,
      sessionFile: "/tmp/old-session.json",
      modelRef: "provider/model",
      mentionRequired: true,
      updatedAt: new Date().toISOString(),
    };
    await stateStore.upsertThread(existing);

    await service.bindWorkspaceByThreadId("thread-1", "ALPHA");

    const updated = await stateStore.getThread("thread-1");
    expect(updated).toMatchObject({
      workspaceName: "alpha",
      workspaceCwd: workspace.path,
      modelRef: "provider/model",
      mentionRequired: true,
    });
    expect(updated).not.toHaveProperty("sessionFile");
  });

  it("unbindWorkspaceByThreadId resets to default conversation workspace and keeps mention/model", async () => {
    const { service, stateStore, config } = await makeHarness();

    await stateStore.upsertThread({
      threadId: "thread-1",
      guildId: "guild-1",
      channelId: "channel-1",
      workspaceCwd: path.join(os.tmpdir(), "bound-workspace"),
      workspaceName: "alpha",
      sessionFile: "/tmp/old-session.json",
      modelRef: "provider/model",
      mentionRequired: false,
      updatedAt: new Date().toISOString(),
    });

    await service.unbindWorkspaceByThreadId("thread-1");

    const updated = await stateStore.getThread("thread-1");
    expect(updated).toMatchObject({
      workspaceCwd: path.join(config.workspacesDir, "guild-1", "thread-1"),
      modelRef: "provider/model",
      mentionRequired: false,
    });
    expect(updated).not.toHaveProperty("workspaceName");
    expect(updated).not.toHaveProperty("sessionFile");
    await expect(fs.pathExists(updated!.workspaceCwd)).resolves.toBe(true);
  });

  it("bind/unbind disposes existing in-memory handle before persisting", async () => {
    const { service, stateStore } = await makeHarness();

    await stateStore.upsertWorkspace({
      name: "alpha",
      path: path.join(os.tmpdir(), "alpha-workspace-dispose"),
      updatedAt: new Date().toISOString(),
    });

    await stateStore.upsertThread({
      threadId: "thread-1",
      guildId: "guild-1",
      channelId: "channel-1",
      workspaceCwd: "/tmp/original",
      mentionRequired: true,
      updatedAt: new Date().toISOString(),
    });

    const dispose = vi.fn();
    const fakeHandle = {
      session: { dispose } as unknown as { dispose: () => void },
      record: {
        threadId: "thread-1",
        guildId: "guild-1",
        channelId: "channel-1",
        workspaceCwd: "/tmp/original",
        mentionRequired: true,
        updatedAt: new Date().toISOString(),
      },
      busy: false,
    };

    // inject lightweight fake handle; no SDK session mocking needed.
    (service as any).handles.set("thread-1", fakeHandle);

    await service.bindWorkspaceByThreadId("thread-1", "alpha");
    expect(dispose).toHaveBeenCalledTimes(1);

    (service as any).handles.set("thread-1", fakeHandle);
    await service.unbindWorkspaceByThreadId("thread-1");
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("keeps mentionRequired persisted across service instances during bind/unbind flow", async () => {
    const { config, stateStore, eventLog, service } = await makeHarness();
    const id = identity("thread-mention");

    await stateStore.upsertWorkspace({
      name: "alpha",
      path: path.join(os.tmpdir(), "alpha-workspace-mention"),
      updatedAt: new Date().toISOString(),
    });

    await stateStore.upsertThread({
      threadId: id.threadId,
      guildId: id.guildId,
      channelId: id.channelId,
      workspaceCwd: path.join(config.workspacesDir, id.guildId, id.threadId),
      mentionRequired: true,
      updatedAt: new Date().toISOString(),
    });

    await service.bindWorkspace(id, "alpha");
    await service.unbindWorkspace(id);

    const restarted = new PiSessionService(config, stateStore, eventLog);
    await expect(restarted.getMentionRequired(id)).resolves.toBe(true);
  });
});
