import { describe, it, expect, vi, beforeEach } from "vitest";
import { DiscordBot } from "./discord-bot.js";

// Lightweight mocks for the pieces DiscordBot interacts with.
function makeBotWithMocks() {
  const sessions = {
    listAvailableProviders: vi.fn().mockResolvedValue(["openai", "ollama"]),
    listModelsForProvider: vi.fn().mockImplementation(async (p: string) => {
      if (p === "openai") return [
        { provider: "openai", id: "gpt-4", name: "gpt-4" },
        { provider: "openai", id: "gpt-4o", name: "gpt-4o" },
      ];
      return [];
    }),
    setModel: vi.fn().mockResolvedValue(undefined),
    listAvailableModels: vi.fn().mockResolvedValue(["openai/gpt-4"]),
  } as any;

  const cfg = {
    discordToken: "token",
    discordClientId: "client",
    discordGuildId: undefined,
    defaultModelProvider: undefined,
    defaultModelId: undefined,
    runTimeoutMs: 30_000,
    maxSteps: 6,
    stateFile: "/tmp/state.json",
    workspacesDir: "/tmp/workspaces",
    messageEditIntervalMs: 100,
    registerCommandsOnBoot: false,
    queueDbFile: "/tmp/queue.db",
    heartbeatIntervalMs: 30_000,
  } as any;

  const eventLog = {} as any;
  const heartbeat = {} as any;
  const queue = {} as any;
  const bot = new DiscordBot(cfg, sessions, eventLog, heartbeat, queue);
  return { bot, sessions };
}

function makeSlashInteraction() {
  const interaction = {
    commandName: "model",
    options: {
      getString: vi.fn().mockReturnValue(null),
    },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    guildId: "guild-1",
    channelId: "channel-1",
    user: { id: "user-1" },
  } as any;
  return interaction;
}

function makeSelectInteraction(customId: string, values: string[], provider?: string) {
  return {
    customId,
    values,
    deferUpdate: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    guildId: "guild-1",
    channelId: "channel-1",
    user: { id: "user-1" },
    channel: {},
  } as any;
}

describe("discord-bot model provider -> model select flow (fast, mocked)", () => {
  let bot: any;
  let sessions: any;

  beforeEach(() => {
    const res = makeBotWithMocks();
    bot = res.bot as any;
    sessions = res.sessions;
  });

  it("/model opens provider selector when no direct model provided", async () => {
    const interaction = makeSlashInteraction();

    await (bot as any).handleSlashCommand(interaction);

    expect(interaction.deferReply).toHaveBeenCalled();
    // editReply should be called with content mentioning providers and components array
    expect(interaction.editReply).toHaveBeenCalled();
    const arg = interaction.editReply.mock.calls[0][0];
    expect(typeof arg).toBe("object");
    expect(String(arg.content)).toContain("Select Model Provider");
    // sessions.listAvailableProviders was consulted
    expect(sessions.listAvailableProviders).toHaveBeenCalled();
  });

  it("selecting a provider shows models and selecting a model sets it", async () => {
    const providerSelect = makeSelectInteraction("model:provider", ["openai"]);

    // provider stage
    await (bot as any).handleModelSelect(providerSelect);

    expect(providerSelect.deferUpdate).toHaveBeenCalled();
    expect(sessions.listModelsForProvider).toHaveBeenCalledWith("openai");
    // editReply should include placeholder to select a model
    expect(providerSelect.editReply).toHaveBeenCalled();
    const providerArg = providerSelect.editReply.mock.calls[0][0];
    expect(String(providerArg.content)).toContain("Select Model");

    // model select stage
    const modelRef = "openai/gpt-4";
    const modelSelect = makeSelectInteraction("model:select", [modelRef]);

    await (bot as any).handleModelSelect(modelSelect);

    expect(modelSelect.deferUpdate).toHaveBeenCalled();
    expect(sessions.setModel).toHaveBeenCalled();
    // setModel should be called with an identity-like object and modelRef string
    const calledWith = sessions.setModel.mock.calls[0];
    expect(calledWith[1]).toBe(modelRef);
    expect(modelSelect.editReply).toHaveBeenCalled();
    const modelArg = modelSelect.editReply.mock.calls[0][0];
    expect(String(modelArg.content)).toContain("Model set to");
  });
});
