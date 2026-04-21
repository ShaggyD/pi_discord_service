import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "./config.js";
import { EventLog } from "./event-log.js";
import { PiSessionService, type ThreadIdentity } from "./pi-session.js";
import { StateStore } from "./store.js";

const tempDirs: string[] = [];

async function makeHarness() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-session-new-test-"));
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

  return { config, stateStore, eventLog, service };
}

const identity: ThreadIdentity = {
  threadId: "thread-1",
  guildId: "guild-1",
  channelId: "channel-1",
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.remove(d)));
});

describe("PiSessionService newSession persistence", () => {
  it("persists mention/workspace/model across service restart", async () => {
    const { config, stateStore, eventLog } = await makeHarness();

    await stateStore.upsertThread({
      threadId: identity.threadId,
      guildId: identity.guildId,
      channelId: identity.channelId,
      workspaceCwd: "/tmp/restart-ws",
      workspaceName: "restart-ws",
      mentionRequired: true,
      modelRef: "openai/gpt-4.1",
      updatedAt: new Date().toISOString(),
    });

    const restarted = new PiSessionService(config, stateStore, eventLog);
    const mention = await restarted.getMentionRequired(identity);
    const binding = await restarted.getWorkspaceBinding(identity.threadId);
    const persisted = await stateStore.getThread(identity.threadId);

    expect(mention).toBe(true);
    expect(binding.workspaceName).toBe("restart-ws");
    expect(persisted?.modelRef).toBe("openai/gpt-4.1");
  });

  it("preserves mention/model/workspace on /new from persisted state", async () => {
    const { stateStore, service } = await makeHarness();

    await stateStore.upsertWorkspace({
      name: "alpha",
      path: path.join(os.tmpdir(), "alpha-preserve"),
      updatedAt: new Date().toISOString(),
    });

    await stateStore.upsertThread({
      threadId: identity.threadId,
      guildId: identity.guildId,
      channelId: identity.channelId,
      workspaceCwd: "/tmp/old",
      workspaceName: "alpha",
      mentionRequired: true,
      modelRef: "openai/gpt-4o",
      updatedAt: new Date().toISOString(),
    });

    const fakeHandle = {
      session: { dispose: vi.fn() },
      record: {
        threadId: identity.threadId,
        guildId: identity.guildId,
        channelId: identity.channelId,
        workspaceCwd: path.join(os.tmpdir(), "alpha-preserve"),
        workspaceName: "alpha",
        mentionRequired: true,
        modelRef: "openai/gpt-4o",
        updatedAt: new Date().toISOString(),
      },
      busy: false,
    };

    (service as any).getOrCreateHandle = vi.fn().mockResolvedValue(fakeHandle);

    await service.newSession(identity);

    const updated = await stateStore.getThread(identity.threadId);
    expect(updated?.mentionRequired).toBe(true);
    expect(updated?.modelRef).toBe("openai/gpt-4o");
    expect(updated?.workspaceName).toBe("alpha");
    expect(updated?.workspaceCwd).toBe(path.join(os.tmpdir(), "alpha-preserve"));
  });

  it("disposes existing in-memory handle and preserves settings from memory on /new", async () => {
    const { stateStore, service } = await makeHarness();

    await stateStore.upsertWorkspace({
      name: "beta",
      path: path.join(os.tmpdir(), "beta-preserve"),
      updatedAt: new Date().toISOString(),
    });

    const dispose = vi.fn();
    const existingHandle = {
      session: { dispose },
      record: {
        threadId: identity.threadId,
        guildId: identity.guildId,
        channelId: identity.channelId,
        workspaceCwd: path.join(os.tmpdir(), "beta-preserve"),
        workspaceName: "beta",
        mentionRequired: false,
        modelRef: "openai/gpt-4.1",
        updatedAt: new Date().toISOString(),
      },
      busy: false,
    };

    (service as any).handles.set(identity.threadId, existingHandle);
    (service as any).getOrCreateHandle = vi.fn().mockResolvedValue(existingHandle);

    await service.newSession(identity);

    expect(dispose).toHaveBeenCalledTimes(1);

    const updated = await stateStore.getThread(identity.threadId);
    expect(updated?.mentionRequired).toBe(false);
    expect(updated?.modelRef).toBe("openai/gpt-4.1");
    expect(updated?.workspaceName).toBe("beta");
  });
});
