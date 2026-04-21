import { createHash } from "node:crypto";
import { REST, Routes, SlashCommandBuilder, type SlashCommandOptionsOnlyBuilder } from "discord.js";
import { DefaultResourceLoader } from "@mariozechner/pi-coding-agent";
import type { AppConfig } from "../config.js";
import type { EventLog } from "../event-log.js";
import { BASE_COMMANDS, BASE_COMMAND_NAMES } from "./base-commands.js";
import type { SQLiteQueue } from "../sqlite-queue.js";

export interface DynamicPromptLoadResult {
  commands: SlashCommandOptionsOnlyBuilder[];
  dynamicPromptMap: Map<string, string>;
}

export async function loadDynamicPromptCommands(eventLog: EventLog): Promise<DynamicPromptLoadResult> {
  const dynamicPromptMap = new Map<string, string>();
  const loader = new DefaultResourceLoader({ cwd: process.cwd() });
  await loader.reload();
  const { prompts } = loader.getPrompts();

  const commands: SlashCommandOptionsOnlyBuilder[] = [];
  const used = new Set([...BASE_COMMAND_NAMES]);

  for (const prompt of prompts) {
    const discordName = toDiscordCommandName(prompt.name);
    if (!discordName || used.has(discordName)) continue;

    used.add(discordName);
    dynamicPromptMap.set(discordName, prompt.name);

    commands.push(
      new SlashCommandBuilder()
        .setName(discordName)
        .setDescription((prompt.description || `Run prompt template /${prompt.name}`).slice(0, 100))
        .addStringOption((o) => o.setName("input").setDescription("Optional extra instructions").setRequired(false))
        .setDMPermission(true),
    );

    if (commands.length >= 40) break;
  }

  eventLog.info(`Loaded ${commands.length} dynamic slash prompt command(s)`);
  return { commands, dynamicPromptMap };
}

export async function registerCommands(
  config: AppConfig,
  queue: SQLiteQueue,
  eventLog: EventLog,
): Promise<{ body: any[]; dynamicPromptMap: Map<string, string> }> {
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const { commands: dynamicCommands, dynamicPromptMap } = await loadDynamicPromptCommands(eventLog);
  const body = [...BASE_COMMANDS, ...dynamicCommands].map((cmd) => cmd.toJSON());

  const globalHash = hashCommandBody({ scope: "global", body });
  const lastGlobalHash = queue.getConfig("discord.commands.global.hash");
  if (lastGlobalHash !== globalHash) {
    const globalRoute = Routes.applicationCommands(config.discordClientId);
    await rest.put(globalRoute, { body });
    queue.setConfig("discord.commands.global.hash", globalHash);
    eventLog.info(`Upserted ${body.length} global slash commands (including dynamic prompts)`);
  } else {
    eventLog.info("Skipped global slash registration (unchanged)");
  }

  if (config.discordGuildId) {
    const guildHash = hashCommandBody({ scope: "guild", guildId: config.discordGuildId, body });
    const guildKey = `discord.commands.guild.${config.discordGuildId}.hash`;
    const lastGuildHash = queue.getConfig(guildKey);
    if (lastGuildHash !== guildHash) {
      const guildRoute = Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId);
      await rest.put(guildRoute, { body });
      queue.setConfig(guildKey, guildHash);
      eventLog.info(`Upserted ${body.length} guild slash commands (including dynamic prompts)`);
    } else {
      eventLog.info(`Skipped guild slash registration for ${config.discordGuildId} (unchanged)`);
    }
  }

  return { body, dynamicPromptMap };
}

function toDiscordCommandName(name: string): string | undefined {
  const normalized = name.toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  if (normalized.length < 1 || normalized.length > 32) return undefined;
  if (!/^[a-z0-9_-]+$/.test(normalized)) return undefined;
  return normalized;
}

function hashCommandBody(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}
