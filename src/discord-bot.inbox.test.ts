import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordBot } from "./discord-bot.js";
import { SQLiteQueue } from "./sqlite-queue.js";

const tempDirs: string[] = [];

function makeConfig(queueDbFile: string) {
  return {
    discordToken: "token",
    discordClientId: "client",
    discordGuildId: undefined,
    defaultModelProvider: undefined,
    defaultModelId: undefined,
    runTimeoutMs: 30_000,
    maxSteps: 8,
    stateFile: "/tmp/state.json",
    workspacesDir: "/tmp/workspaces",
    messageEditIntervalMs: 100,
    registerCommandsOnBoot: false,
    queueDbFile,
    heartbeatIntervalMs: 30_000,
  } as any;
}

function makeBaseInteraction(commandName: string) {
  return {
    commandName,
    guildId: "guild-1",
    channelId: "channel-1",
    channel: { type: 0 },
    user: { id: "user-1" },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
    options: {
      getString: vi.fn(),
      getInteger: vi.fn(),
      getBoolean: vi.fn(),
      getSubcommand: vi.fn(),
    },
  } as any;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.remove(d)));
});

describe("DiscordBot agent inbox/broadcast", () => {
  it("/agent-broadcast enqueues one message per target workspace", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-bot-test-"));
    tempDirs.push(dir);

    const queue = new SQLiteQueue(path.join(dir, "queue.db"));
    const sessions = {
      listWorkspaces: vi.fn().mockResolvedValue([
        { name: "alpha", path: "/tmp/a", updatedAt: new Date().toISOString() },
        { name: "beta", path: "/tmp/b", updatedAt: new Date().toISOString() },
      ]),
      getWorkspaceBinding: vi.fn().mockResolvedValue({ workspaceName: "main", workspaceCwd: "/tmp/main" }),
    } as any;

    const bot = new DiscordBot(makeConfig(path.join(dir, "queue.db")), sessions, { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any, {} as any, queue);
    const interaction = makeBaseInteraction("agent-broadcast");

    interaction.options.getString.mockImplementation((name: string, required?: boolean) => {
      if (name === "workspaces") return "alpha,beta";
      if (name === "prompt") return "run task";
      if (!required) return null;
      return null;
    });

    await (bot as any).handleSlashCommand(interaction);

    const rows = queue.listMessages({ statuses: ["pending"], limit: 10 });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.to_workspace).sort()).toEqual(["alpha", "beta"]);
    expect(interaction.editReply).toHaveBeenCalled();
  });

  it("/agent-inbox action ack/retry mutates queue state", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-bot-test-"));
    tempDirs.push(dir);

    const queue = new SQLiteQueue(path.join(dir, "queue.db"));
    const id = queue.enqueue("main", "alpha", "workspace_prompt", { prompt: "hello" });
    queue.claimDue(1);

    const sessions = {
      listWorkspaces: vi.fn().mockResolvedValue([]),
      getWorkspaceBinding: vi.fn().mockResolvedValue({}),
    } as any;

    const bot = new DiscordBot(makeConfig(path.join(dir, "queue.db")), sessions, { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any, {} as any, queue);

    const ackInteraction = makeBaseInteraction("agent-inbox");
    ackInteraction.options.getString.mockImplementation((name: string) => {
      if (name === "action") return "ack";
      if (name === "workspace" || name === "status") return null;
      return null;
    });
    ackInteraction.options.getInteger.mockImplementation((name: string) => {
      if (name === "id") return id;
      if (name === "limit") return 20;
      return null;
    });

    await (bot as any).handleSlashCommand(ackInteraction);

    const done = queue.listMessages({ statuses: ["done"], limit: 10 });
    expect(done.some((r) => r.id === id)).toBe(true);

    const retryInteraction = makeBaseInteraction("agent-inbox");
    retryInteraction.options.getString.mockImplementation((name: string) => {
      if (name === "action") return "retry";
      if (name === "workspace" || name === "status") return null;
      return null;
    });
    retryInteraction.options.getInteger.mockImplementation((name: string) => {
      if (name === "id") return id;
      if (name === "limit") return 20;
      return null;
    });

    await (bot as any).handleSlashCommand(retryInteraction);

    const pending = queue.listMessages({ statuses: ["pending"], limit: 10 });
    expect(pending.some((r) => r.id === id)).toBe(true);
  });
});
