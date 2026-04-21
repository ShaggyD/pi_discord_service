import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { ReplyMeta, ThreadIdentity } from "../pi-session.js";

export interface PendingSuggestion {
  id: string;
  identity: ThreadIdentity;
  question: string;
  options: string[];
  allowCustom: boolean;
  createdAt: number;
}

export interface PendingBusyPrompt {
  id: string;
  identity: ThreadIdentity;
  prompt: string;
  createdAt: number;
}

export interface InteractionHandlersAdapter {
  sessions: any;
  pendingSuggestions: Map<string, PendingSuggestion>;
  pendingBusyPrompts: Map<string, PendingBusyPrompt>;

  getIdentityFromContext(context: { guildId: string | null; channelId: string; channel: any; userId: string }): ThreadIdentity;
  formatStatusText(identity: ThreadIdentity): Promise<string>;
  buildCommandActionRows(mentionRequired: boolean): any[];
  renderReplyWithSuggestion(identity: ThreadIdentity, text: string, meta: ReplyMeta): { content: string; components: readonly any[] };
  editInteractionWithContinuation(
    interaction: { editReply: (options: any) => Promise<any>; followUp: (options: any) => Promise<any> },
    payload: { content: string; components?: readonly any[] },
  ): Promise<void>;
}

export function createInteractionHandlers(adapter: InteractionHandlersAdapter) {
  const handleCommandButton = async (interaction: ButtonInteraction): Promise<boolean> => {
    if (!interaction.customId.startsWith("cmd:")) return false;

    const identity = adapter.getIdentityFromContext({
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      channel: interaction.channel,
      userId: interaction.user.id,
    });

    if (interaction.customId === "cmd:ask") {
      const modal = new ModalBuilder()
        .setCustomId("cmdask")
        .setTitle("Ask Pi")
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder().setCustomId("cmd_prompt").setLabel("Prompt").setStyle(TextInputStyle.Paragraph).setRequired(true),
          ),
        );
      await interaction.showModal(modal);
      return true;
    }

    if (interaction.customId === "cmd:status") {
      await interaction.deferUpdate();
      const mentionRequired = await adapter.sessions.getMentionRequired(identity);
      await interaction.editReply({ content: await adapter.formatStatusText(identity), components: adapter.buildCommandActionRows(mentionRequired) });
      return true;
    }

    if (interaction.customId === "cmd:new") {
      await interaction.deferUpdate();
      await adapter.sessions.newSession(identity);
      await interaction.editReply({ content: "Started a fresh session for this conversation.", components: [] });
      return true;
    }

    if (interaction.customId === "cmd:abort") {
      await interaction.deferUpdate();
      const aborted = await adapter.sessions.abort(identity.threadId);
      await interaction.editReply({
        content: aborted ? "Abort signal sent.\n\nUse `/status` to refresh or `/ask` to continue." : "No active session in memory.",
        components: [],
      });
      return true;
    }

    if (interaction.customId.startsWith("cmd:mentions:")) {
      const mode = interaction.customId.split(":")[2];
      const required = mode === "on";
      await interaction.deferUpdate();
      await adapter.sessions.setMentionRequired(identity, required);
      await interaction.editReply({ content: `mention_required set to ${required} for this conversation.`, components: [] });
      return true;
    }

    await interaction.reply({ content: "Unknown command action", ephemeral: true });
    return true;
  };

  const handleModelSelect = async (interaction: StringSelectMenuInteraction): Promise<boolean> => {
    if (!interaction.customId.startsWith("model:")) return false;
    const [, action] = interaction.customId.split(":");

    if (action === "provider") {
      const provider = interaction.values[0];
      await interaction.deferUpdate();
      const models = await adapter.sessions.listModelsForProvider(provider);
      if (models.length === 0) {
        await interaction.editReply({ content: `No models available for provider **${provider}**.`, components: [] });
        return true;
      }
      const modelOptions = models.slice(0, 25).map((m: any) => ({
        label: m.name,
        value: `${m.provider}/${m.id}`,
        description: `${m.provider}/${m.id}`,
      }));
      const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId("model:select").setPlaceholder(`Select a ${provider} model...`).addOptions(modelOptions),
      );
      await interaction.editReply({
        content: `**Select Model** from **${provider}**\n${models.length} model${models.length !== 1 ? "s" : ""} available.`,
        components: [row],
      });
      return true;
    }

    if (action === "select") {
      const modelRef = interaction.values[0];
      await interaction.deferUpdate();
      const identity = adapter.getIdentityFromContext({
        guildId: interaction.guildId,
        channelId: interaction.channelId,
        channel: interaction.channel,
        userId: interaction.user.id,
      });
      await adapter.sessions.setModel(identity, modelRef);
      await interaction.editReply({ content: `✅ Model set to **${modelRef}**`, components: [] });
      return true;
    }

    return false;
  };

  const handleCommandModal = async (interaction: ModalSubmitInteraction): Promise<boolean> => {
    if (interaction.customId !== "cmdask") return false;
    const channelId = interaction.channelId ?? interaction.channel?.id;
    if (!channelId) {
      await interaction.reply({ content: "Could not resolve channel context for this interaction.", ephemeral: true });
      return true;
    }

    const identity = adapter.getIdentityFromContext({ guildId: interaction.guildId, channelId, channel: interaction.channel, userId: interaction.user.id });
    const prompt = interaction.fields.getTextInputValue("cmd_prompt").trim();
    const ephemeral = Boolean(interaction.guildId);

    if (!prompt) {
      await interaction.reply({ content: "Prompt cannot be empty.", ephemeral: true });
      return true;
    }

    await interaction.deferReply({ ephemeral });
    try {
      const final = await adapter.sessions.runPrompt(identity, prompt, { onTextDelta: async () => {} });
      const rendered = adapter.renderReplyWithSuggestion(identity, final.text, final.meta);
      const mentionRequired = await adapter.sessions.getMentionRequired(identity);
      await adapter.editInteractionWithContinuation(interaction, {
        ...rendered,
        components: [...rendered.components, ...adapter.buildCommandActionRows(mentionRequired)].slice(0, 5),
      });
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      await interaction.editReply(`Error: ${messageText}`);
    }

    return true;
  };

  return { handleCommandButton, handleModelSelect, handleCommandModal };
}
