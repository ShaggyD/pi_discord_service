import { ChannelType, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction, type ThreadChannel } from "discord.js";
import type { ReplyMeta, ThreadIdentity } from "../pi-session.js";
import { formatForDiscord } from "../discord-format.js";

export function formatDiscordReply(text: string, meta?: ReplyMeta): string {
  return limitDiscord(withFooter(formatForDiscord(text), meta));
}

export function splitDiscordMessage(text: string, max = 1900): string[] {
  if (text.length <= max) return [text];

  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + max, text.length);
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end);
      if (newline > i + Math.floor(max * 0.6)) {
        end = newline;
      }
    }
    chunks.push(text.slice(i, end).trim());
    i = end;
  }

  return chunks.filter((c) => c.length > 0);
}

export function withFooter(text: string, meta?: ReplyMeta): string {
  if (!meta) return text;
  const context = !meta.contextUsage
    ? "unknown"
    : `${meta.contextUsage.tokens ?? "?"}/${meta.contextUsage.contextWindow} (${meta.contextUsage.percent == null ? "?" : `${meta.contextUsage.percent.toFixed(1)}%`})`;

  const footer = ["", "---", `model: ${meta.model}`, `thinking: ${meta.thinkingLevel}`, `context: ${context}`].join("\n");
  return `${text}${footer}`;
}

export function limitDiscord(text: string): string {
  const max = 1900;
  if (text.length <= max) return text;
  return `${text.slice(0, max - 20)}\n\n[truncated]`;
}

export function getIdentityFromInteraction(interaction: ChatInputCommandInteraction): ThreadIdentity {
  return getIdentityFromContext({
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    channel: interaction.channel,
    userId: interaction.user.id,
  });
}

export function getIdentityFromContext(context: {
  guildId: string | null;
  channelId: string;
  channel: ChatInputCommandInteraction["channel"] | ButtonInteraction["channel"] | ModalSubmitInteraction["channel"];
  userId: string;
}): ThreadIdentity {
  if (!context.guildId) {
    return {
      threadId: `dm-${context.channelId}`,
      guildId: `dm-${context.userId}`,
      channelId: context.channelId,
    };
  }

  if (context.channel?.type === ChannelType.PublicThread || context.channel?.type === ChannelType.PrivateThread) {
    const channel = context.channel as ThreadChannel;
    return {
      threadId: context.channelId,
      guildId: context.guildId,
      channelId: channel.parentId ?? context.channelId,
    };
  }

  return {
    threadId: `channel-${context.channelId}`,
    guildId: context.guildId,
    channelId: context.channelId,
  };
}
