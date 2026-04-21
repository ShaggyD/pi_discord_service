import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  Partials,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Message,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type ThreadChannel,
} from "discord.js";
import type { AppConfig } from "./config.js";
import {
  formatDiscordReply,
  getIdentityFromContext,
  getIdentityFromInteraction,
  limitDiscord,
  splitDiscordMessage,
} from "./discord/message-helpers.js";
import { DiscordAttachmentParser } from "./discord/attachment-parsing.js";
import { BusySessionError, PiSessionService, RunawayAbortError, type ReplyMeta, type ThreadIdentity } from "./pi-session.js";
import type { EventLog } from "./event-log.js";
import type { HeartbeatService } from "./heartbeat.js";
import { SQLiteQueue } from "./sqlite-queue.js";
import { extractUiSuggestion, type UISuggestion } from "./ui-suggestions.js";
import { loadDynamicPromptCommands, registerCommands } from "./discord/command-registration.js";
import { createSlashHandlers } from "./discord/slash-handlers.js";
import { createInteractionHandlers, type PendingBusyPrompt, type PendingSuggestion } from "./discord/interaction-handlers.js";

export class DiscordBot {
  private readonly client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel, Partials.Message, Partials.User],
  });

  private hasLoggedGatewayConfig = false;
  private suggestionCounter = 0;
  private busyPromptCounter = 0;
  private readonly pendingSuggestions = new Map<string, PendingSuggestion>();
  private readonly pendingBusyPrompts = new Map<string, PendingBusyPrompt>();
  private readonly dynamicPromptCommands = new Map<string, string>();

  private readonly slashHandlers: ReturnType<typeof createSlashHandlers>;
  private readonly interactionHandlers: ReturnType<typeof createInteractionHandlers>;

  constructor(
    private readonly config: AppConfig,
    private readonly sessions: PiSessionService,
    private readonly eventLog: EventLog,
    private readonly heartbeat: HeartbeatService,
    private readonly queue: SQLiteQueue,
    private readonly attachmentParser: DiscordAttachmentParser = new DiscordAttachmentParser({ eventLog }),
  ) {
    this.slashHandlers = createSlashHandlers({
      getIdentityFromInteraction: (interaction) => this.getIdentityFromInteraction(interaction),
      formatStatusText: (identity) => this.formatStatusText(identity),
      buildCommandActionRows: (mentionRequired) => this.buildCommandActionRows(mentionRequired),
      renderReplyWithSuggestion: (identity, text, meta) => this.renderReplyWithSuggestion(identity, text, meta),
      editInteractionWithContinuation: (interaction, payload) => this.editInteractionWithContinuation(interaction, payload),
      registerBusyPrompt: (identity, prompt) => this.registerBusyPrompt(identity, prompt),
      buildBusyPromptActionRows: (busyPromptId) => this.buildBusyPromptActionRows(busyPromptId),
      dynamicPromptCommands: this.dynamicPromptCommands,
      sessions: this.sessions,
      heartbeat: this.heartbeat,
      queue: this.queue,
      client: this.client,
      config: this.config,
    });

    this.interactionHandlers = createInteractionHandlers({
      sessions: this.sessions,
      pendingSuggestions: this.pendingSuggestions,
      pendingBusyPrompts: this.pendingBusyPrompts,
      getIdentityFromContext: (context) => this.getIdentityFromContext(context),
      formatStatusText: (identity) => this.formatStatusText(identity),
      buildCommandActionRows: (mentionRequired) => this.buildCommandActionRows(mentionRequired),
      renderReplyWithSuggestion: (identity, text, meta) => this.renderReplyWithSuggestion(identity, text, meta),
      editInteractionWithContinuation: (interaction, payload) => this.editInteractionWithContinuation(interaction, payload),
    });
  }

  async start(): Promise<void> {
    this.client.once(Events.ClientReady, async (readyClient) => {
      this.eventLog.info(`Discord ready as ${readyClient.user.tag}`);
      await this.syncDynamicPromptCommands();
    });

    this.client.on(Events.InteractionCreate, async (interaction) => {
      try {
        if (interaction.isAutocomplete()) {
          await this.handleAutocomplete(interaction);
          return;
        }

        if (interaction.isChatInputCommand()) {
          await this.handleSlashCommand(interaction);
          return;
        }

        if (interaction.isButton()) {
          const handledCommand = await this.handleCommandButton(interaction);
          if (handledCommand) return;
          await this.handleSuggestionButton(interaction);
          return;
        }

        if (interaction.isStringSelectMenu()) {
          const handledModel = await this.handleModelSelect(interaction);
          if (handledModel) return;
          await this.handleSuggestionSelect(interaction);
          return;
        }

        if (interaction.isModalSubmit()) {
          const handledCommand = await this.handleCommandModal(interaction);
          if (handledCommand) return;
          await this.handleSuggestionModal(interaction);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.eventLog.error(`Interaction failed: ${message}`);
        const body = { content: `Error: ${message}`, ephemeral: true };
        if (interaction.isRepliable()) {
          if (interaction.deferred || interaction.replied) {
            await interaction.followUp(body);
          } else {
            await interaction.reply(body);
          }
        }
      }
    });

    this.client.on(Events.MessageCreate, async (message) => {
      try {
        await this.handleMessage(message);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.eventLog.error(`Message handling failed: ${msg}`);
      }
    });

    await this.client.login(this.config.discordToken);
  }

  async stop(): Promise<void> {
    try {
      await this.client.destroy();
    } catch {
      // ignore shutdown errors
    }
  }

  async postWorkspaceAgentResponse(event: {
    messageId: number;
    fromWorkspace: string;
    toWorkspace: string;
    payload: {
      originThreadId?: string;
      originChannelId?: string;
      originUserId?: string;
    };
    text?: string;
    error?: string;
    finalFailure?: boolean;
  }): Promise<void> {
    if (!this.client.isReady()) return;

    const contentRaw = event.finalFailure
      ? [
          `⚠️ **Workspace agent failed after retries** (${event.fromWorkspace} → ${event.toWorkspace}, #${event.messageId})`,
          event.error ? `Error: ${event.error}` : "Unknown error",
        ].join("\n")
      : [
          `🤖 **Workspace agent reply** (${event.fromWorkspace} → ${event.toWorkspace}, #${event.messageId})`,
          event.text ?? "(no text)",
        ].join("\n\n");

    const mention = event.payload.originUserId ? `<@${event.payload.originUserId}>\n` : "";
    const chunks = splitDiscordMessage(`${mention}${contentRaw}`);

    const candidates = [event.payload.originThreadId, event.payload.originChannelId]
      .filter((v): v is string => Boolean(v))
      .filter((id) => !id.startsWith("dm-") && !id.startsWith("channel-"));

    for (const channelId of candidates) {
      try {
        const channel = await this.client.channels.fetch(channelId);
        if (!channel || !("isTextBased" in channel) || !channel.isTextBased()) continue;
        if (!("send" in channel) || typeof channel.send !== "function") continue;
        for (let i = 0; i < chunks.length; i += 1) {
          const content = i === 0 ? chunks[i] : `**Continued (${i + 1}/${chunks.length})**\n${chunks[i]}`;
          await channel.send({ content });
        }
        return;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.eventLog.warn(`Failed posting workspace response to ${channelId}: ${msg}`);
      }
    }

    this.eventLog.warn(`Workspace response ${event.messageId} had no routable Discord destination`);
  }

  private async editInteractionWithContinuation(
    interaction: { editReply: (options: any) => Promise<any>; followUp: (options: any) => Promise<any> },
    payload: { content: string; components?: readonly any[] },
  ): Promise<void> {
    const chunks = splitDiscordMessage(payload.content);
    await interaction.editReply({ ...payload, content: chunks[0] ?? "(empty)" });
    for (let i = 1; i < chunks.length; i += 1) {
      await interaction.followUp({
        content: `**Continued (${i + 1}/${chunks.length})**\n${chunks[i]}`,
      });
    }
  }

  private async editMessageWithContinuation(
    message: Message,
    payload: { content: string; components?: readonly any[] },
  ): Promise<void> {
    const chunks = splitDiscordMessage(payload.content);
    await message.edit({ ...payload, content: chunks[0] ?? "(empty)" });
    for (let i = 1; i < chunks.length; i += 1) {
      await message.reply({ content: `**Continued (${i + 1}/${chunks.length})**\n${chunks[i]}` });
    }
  }

  private async syncDynamicPromptCommands(): Promise<void> {
    const dynamicPromptMap = this.config.registerCommandsOnBoot
      ? (await registerCommands(this.config, this.queue, this.eventLog)).dynamicPromptMap
      : (await loadDynamicPromptCommands(this.eventLog)).dynamicPromptMap;

    this.dynamicPromptCommands.clear();
    for (const [key, value] of dynamicPromptMap.entries()) {
      this.dynamicPromptCommands.set(key, value);
    }
  }

  private async handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
    await this.slashHandlers.handleAutocomplete(interaction);
  }


  private async handleSlashCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    await this.slashHandlers.handleSlashCommand(interaction);
  }


  private async handleMessage(message: Message): Promise<void> {
    if (message.author.bot) return;

    if (!this.hasLoggedGatewayConfig) {
      this.hasLoggedGatewayConfig = true;
      this.eventLog.info(`Gateway intents bitfield=${this.client.options.intents}`);
    }

    this.eventLog.info(
      `Inbound message type=${ChannelType[message.channel.type] ?? message.channel.type} guild=${message.guildId ?? "dm"} author=${message.author.id}`,
      message.channel.id,
    );

    const isDm = message.channel.isDMBased() && !message.guildId;
    const isGuildThread = Boolean(message.guildId) && message.channel.isThread();
    const isGuildChannel = Boolean(message.guildId) && !message.channel.isThread();

    let prompt = message.content.trim();
    let identity: { threadId: string; guildId: string; channelId: string } | undefined;

    if (isDm) {
      identity = {
        threadId: `dm-${message.channel.id}`,
        guildId: `dm-${message.author.id}`,
        channelId: message.channel.id,
      };
    } else if (isGuildThread) {
      const thread = message.channel as ThreadChannel;
      identity = {
        threadId: thread.id,
        guildId: message.guildId!,
        channelId: thread.parentId ?? thread.id,
      };
    } else if (isGuildChannel) {
      identity = {
        threadId: `channel-${message.channel.id}`,
        guildId: message.guildId!,
        channelId: message.channel.id,
      };
    }

    const isMentioned = message.mentions.has(this.client.user?.id ?? "");

    if (!identity) return;

    const mentionRequired = await this.sessions.getMentionRequired(identity);
    if (mentionRequired && !isMentioned) return;

    prompt = prompt
      .replace(`<@${this.client.user?.id}>`, "")
      .replace(`<@!${this.client.user?.id}>`, "")
      .trim();

    const attachmentPayload = await this.attachmentParser.extractFromMessage(message);

    if (!prompt && attachmentPayload.inlineImages.length === 0 && attachmentPayload.inlineFiles.length === 0) {
      if (isDm) {
        await message.reply(
          "I received your DM but message content is empty. You can also attach images/files and I will use them as context.",
        );
      }
      return;
    }

    if (!prompt) {
      prompt = "Please analyze the attached files/images and summarize key points.";
    }

    const reply = await message.reply("⏳ Thinking...");
    const throttledEdit = this.makeThrottledEditor(reply);

    try {
      const final = await this.sessions.runPrompt(
        identity,
        prompt,
        {
          onTextDelta: async (text) => throttledEdit(limitDiscord(text)),
        },
        attachmentPayload,
      );
      const rendered = this.renderReplyWithSuggestion(identity, final.text, final.meta);
      await this.editMessageWithContinuation(reply, rendered);
    } catch (error) {
      if (error instanceof BusySessionError) {
        const busyId = this.registerBusyPrompt(identity, prompt);
        await reply.edit({
          content: this.formatDiscordReply(
            "I am already processing a request. Do you want to queue this message for later or steer the current run?",
            this.sessions.getThreadMeta(identity.threadId),
          ),
          components: this.buildBusyPromptActionRows(busyId),
        });
        return;
      }
      if (error instanceof RunawayAbortError) {
        await reply.edit(
          this.formatDiscordReply(
            error.reason === "timeout"
              ? "Stopped: run exceeded timeout limit."
              : "Stopped: run exceeded max step limit.",
            error.meta,
          ),
        );
        return;
      }

      const messageText = error instanceof Error ? error.message : String(error);
      await reply.edit(
        this.formatDiscordReply(`Error: ${messageText}`, this.sessions.getThreadMeta(identity.threadId)),
      );
    }
  }

  private renderReplyWithSuggestion(identity: ThreadIdentity, text: string, meta: ReplyMeta) {
    this.cleanupOldSuggestions();
    const { cleanText, suggestion } = extractUiSuggestion(text);
    const content = this.formatDiscordReply(cleanText, meta);

    if (!suggestion) {
      return { content, components: [] as const };
    }

    const suggestionId = this.registerSuggestion(identity, suggestion);
    const components = this.buildSuggestionComponents(suggestionId, suggestion);
    return { content, components };
  }

  private registerSuggestion(identity: ThreadIdentity, suggestion: UISuggestion): string {
    this.suggestionCounter += 1;
    const id = `${Date.now().toString(36)}${this.suggestionCounter.toString(36)}`;
    this.pendingSuggestions.set(id, {
      id,
      identity,
      question: suggestion.question,
      options: suggestion.options,
      allowCustom: suggestion.allowCustom,
      createdAt: Date.now(),
    });
    return id;
  }

  private buildSuggestionComponents(suggestionId: string, suggestion: UISuggestion) {
    const rows: Array<ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>> = [];

    if (suggestion.kind === "yes_no") {
      const row = new ActionRowBuilder<ButtonBuilder>();
      for (let i = 0; i < Math.min(2, suggestion.options.length); i += 1) {
        const option = suggestion.options[i];
        row.addComponents(
          new ButtonBuilder()
            .setCustomId(`sopt:${suggestionId}:${i}`)
            .setLabel(option)
            .setStyle(option.toLowerCase() === "yes" ? ButtonStyle.Success : ButtonStyle.Secondary),
        );
      }
      rows.push(row);

      rows.push(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`scustom:${suggestionId}`)
            .setLabel("Other…")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(`scancel:${suggestionId}`)
            .setLabel("Cancel")
            .setStyle(ButtonStyle.Danger),
        ),
      );
      return rows;
    }

    const select = new StringSelectMenuBuilder()
      .setCustomId(`sselect:${suggestionId}`)
      .setPlaceholder(suggestion.question)
      .addOptions(
        suggestion.options.slice(0, 10).map((option, idx) => ({
          label: option.slice(0, 100),
          value: String(idx),
        })),
      );

    rows.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));

    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`scustom:${suggestionId}`)
          .setLabel("Other…")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`scancel:${suggestionId}`)
          .setLabel("Cancel")
          .setStyle(ButtonStyle.Danger),
      ),
    );

    return rows;
  }

  private async formatStatusText(identity: ThreadIdentity): Promise<string> {
    const status = this.sessions.getStatus(identity.threadId);
    const models = await this.sessions.listAvailableModels();
    const mentionRequired = await this.sessions.getMentionRequired(identity);
    const workspace = await this.sessions.getWorkspaceBinding(identity.threadId);

    return [
      "## Session Status",
      `- **Active:** ${status.active ? "yes" : "no"}`,
      `- **Busy:** ${status.busy ? "yes" : "no"}`,
      `- **Model:** \`${status.model ?? "(default)"}\``,
      `- **Thinking:** \`${status.thinkingLevel ?? "unknown"}\``,
      `- **Context usage:** ${status.contextPercent == null ? "unknown" : `\`${status.contextPercent.toFixed(1)}%\``}`,
      `- **Mention required:** ${mentionRequired ? "yes" : "no"}`,
      `- **Workspace:** ${workspace.workspaceName ? `\`${workspace.workspaceName}\`` : "(default conversation workspace)"}`,
      `- **Workspace path:** \`${workspace.workspaceCwd ?? "unknown"}\``,
      "",
      "### Available models (sample)",
      `${models.slice(0, 10).map((m) => `- \`${m}\``).join("\n") || "- none"}`,
    ].join("\n");
  }

  private buildCommandActionRows(mentionRequired: boolean) {
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("cmd:ask").setLabel("Ask").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("cmd:status").setLabel("Refresh").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`cmd:mentions:${mentionRequired ? "off" : "on"}`)
          .setLabel(mentionRequired ? "Mentions: ON" : "Mentions: OFF")
          .setStyle(mentionRequired ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("cmd:new").setLabel("New").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("cmd:abort").setLabel("Abort").setStyle(ButtonStyle.Danger),
      ),
    ];
  }

  private async handleCommandButton(interaction: ButtonInteraction): Promise<boolean> {
    if (interaction.customId.startsWith("busy:")) {
      await this.handleBusyPromptButton(interaction);
      return true;
    }
    return this.interactionHandlers.handleCommandButton(interaction);
  }


  private async handleModelSelect(interaction: StringSelectMenuInteraction): Promise<boolean> {
    return this.interactionHandlers.handleModelSelect(interaction);
  }


  private async handleCommandModal(interaction: ModalSubmitInteraction): Promise<boolean> {
    return this.interactionHandlers.handleCommandModal(interaction);
  }


  private registerBusyPrompt(identity: ThreadIdentity, prompt: string): string {
    this.busyPromptCounter += 1;
    const id = `${Date.now().toString(36)}b${this.busyPromptCounter.toString(36)}`;
    this.pendingBusyPrompts.set(id, {
      id,
      identity,
      prompt,
      createdAt: Date.now(),
    });
    return id;
  }

  private buildBusyPromptActionRows(busyPromptId: string) {
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`busy:queue:${busyPromptId}`)
          .setLabel("Queue for later")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`busy:steer:${busyPromptId}`)
          .setLabel("Steer current run")
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(`busy:cancel:${busyPromptId}`)
          .setLabel("Cancel")
          .setStyle(ButtonStyle.Danger),
      ),
    ];
  }

  private async handleBusyPromptButton(interaction: ButtonInteraction): Promise<void> {
    const [, action, id] = interaction.customId.split(":");
    const pending = this.pendingBusyPrompts.get(id);
    if (!pending) {
      await interaction.reply({ content: "This queued prompt option expired. Please send again.", ephemeral: true });
      return;
    }

    if (action === "cancel") {
      this.pendingBusyPrompts.delete(id);
      await interaction.deferUpdate();
      await interaction.editReply({
        content: "Cancelled queued prompt options.",
        components: [],
      });
      return;
    }

    const mode = action === "steer" ? "steer" : action === "queue" ? "followUp" : undefined;
    if (!mode) {
      await interaction.reply({ content: "Unknown queue action.", ephemeral: true });
      return;
    }

    try {
      await this.sessions.queueBusyPromptByThreadId(pending.identity.threadId, pending.prompt, mode);
      this.pendingBusyPrompts.delete(id);
      await interaction.deferUpdate();
      await interaction.editReply({
        content: mode === "steer"
          ? "Queued as a steering prompt. I will pivot when possible."
          : "Queued as a follow-up prompt. I will run it after the current task.",
        components: [],
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      await interaction.reply({ content: `Unable to queue prompt: ${msg}`, ephemeral: true });
    }
  }

  private async handleSuggestionButton(interaction: ButtonInteraction): Promise<void> {
    if (interaction.customId.startsWith("scancel:")) {
      const suggestionId = interaction.customId.split(":")[1];
      this.pendingSuggestions.delete(suggestionId);
      await interaction.deferUpdate();
      await interaction.editReply({
        content: "Suggestion cancelled. Send your own custom reply any time.",
        components: [],
      });
      return;
    }

    if (interaction.customId.startsWith("scustom:")) {
      const suggestionId = interaction.customId.split(":")[1];
      const suggestion = this.pendingSuggestions.get(suggestionId);
      if (!suggestion) {
        await interaction.reply({ content: "This suggestion has expired. Ask again.", ephemeral: true });
        return;
      }

      const modal = new ModalBuilder()
        .setCustomId(`smodal:${suggestionId}`)
        .setTitle("Custom response")
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId("custom_response")
              .setLabel("Your response")
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(true),
          ),
        );

      await interaction.showModal(modal);
      return;
    }

    if (!interaction.customId.startsWith("sopt:")) return;

    const [, suggestionId, optionIndexRaw] = interaction.customId.split(":");
    const optionIndex = Number(optionIndexRaw);
    const suggestion = this.pendingSuggestions.get(suggestionId);
    if (!suggestion || Number.isNaN(optionIndex) || !suggestion.options[optionIndex]) {
      await interaction.reply({ content: "This suggestion has expired. Ask again.", ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    await this.runSuggestedFollowUp(interaction, suggestion, suggestion.options[optionIndex]);
  }

  private async handleSuggestionSelect(interaction: StringSelectMenuInteraction): Promise<void> {
    if (!interaction.customId.startsWith("sselect:")) return;

    const suggestionId = interaction.customId.split(":")[1];
    const suggestion = this.pendingSuggestions.get(suggestionId);
    if (!suggestion) {
      await interaction.reply({ content: "This suggestion has expired. Ask again.", ephemeral: true });
      return;
    }

    const idx = Number(interaction.values[0]);
    const selected = suggestion.options[idx];
    if (!selected) {
      await interaction.reply({ content: "Invalid selection.", ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    await this.runSuggestedFollowUp(interaction, suggestion, selected);
  }

  private async handleSuggestionModal(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.customId.startsWith("smodal:")) return;

    const suggestionId = interaction.customId.split(":")[1];
    const suggestion = this.pendingSuggestions.get(suggestionId);
    if (!suggestion) {
      await interaction.reply({ content: "This suggestion has expired. Ask again.", ephemeral: true });
      return;
    }

    const customResponse = interaction.fields.getTextInputValue("custom_response").trim();
    if (!customResponse) {
      await interaction.reply({ content: "Custom response cannot be empty.", ephemeral: true });
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    await this.runSuggestedFollowUp(interaction, suggestion, customResponse);
  }

  private async runSuggestedFollowUp(
    interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
    suggestion: PendingSuggestion,
    selectedValue: string,
  ): Promise<void> {
    const prompt = [
      `Suggested question: ${suggestion.question}`,
      `User response: ${selectedValue}`,
      "Continue with that answer and proceed.",
    ].join("\n");

    try {
      const final = await this.sessions.runPrompt(suggestion.identity, prompt, {
        onTextDelta: async () => {
          // keep interactions stable; final only
        },
      });

      const rendered = this.renderReplyWithSuggestion(suggestion.identity, final.text, final.meta);
      const mentionRequired = await this.sessions.getMentionRequired(suggestion.identity);
      await this.editInteractionWithContinuation(interaction, {
        ...rendered,
        components: [...rendered.components, ...this.buildCommandActionRows(mentionRequired)].slice(0, 5),
      });
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      await interaction.editReply(`Error: ${messageText}`);
    }
  }

  private cleanupOldSuggestions(): void {
    const ttlMs = 30 * 60 * 1000;
    const cutoff = Date.now() - ttlMs;
    for (const [id, suggestion] of this.pendingSuggestions.entries()) {
      if (suggestion.createdAt < cutoff) {
        this.pendingSuggestions.delete(id);
      }
    }
    for (const [id, prompt] of this.pendingBusyPrompts.entries()) {
      if (prompt.createdAt < cutoff) {
        this.pendingBusyPrompts.delete(id);
      }
    }
  }

  private makeThrottledEditor(message: Message) {
    let lastEdit = 0;
    let queued = "";
    let timer: ReturnType<typeof setTimeout> | undefined;

    return async (next: string) => {
      queued = next;
      const now = Date.now();
      const elapsed = now - lastEdit;
      const push = async () => {
        lastEdit = Date.now();
        await message.edit(queued);
      };

      if (elapsed >= this.config.messageEditIntervalMs) {
        if (timer) clearTimeout(timer);
        timer = undefined;
        await push();
        return;
      }

      if (!timer) {
        timer = setTimeout(() => {
          timer = undefined;
          void push();
        }, this.config.messageEditIntervalMs - elapsed);
      }
    };
  }

  private formatDiscordReply(text: string, meta?: ReplyMeta): string {
    return formatDiscordReply(text, meta);
  }

  private getIdentityFromInteraction(interaction: ChatInputCommandInteraction): ThreadIdentity {
    return getIdentityFromInteraction(interaction);
  }

  private getIdentityFromContext(context: {
    guildId: string | null;
    channelId: string;
    channel: ChatInputCommandInteraction["channel"] | ButtonInteraction["channel"] | ModalSubmitInteraction["channel"];
    userId: string;
  }): ThreadIdentity {
    return getIdentityFromContext(context);
  }
}

