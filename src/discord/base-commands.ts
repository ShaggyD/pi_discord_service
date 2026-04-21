import { SlashCommandBuilder } from "discord.js";

export const BASE_COMMANDS = [
  new SlashCommandBuilder().setName("new").setDescription("Start a fresh Pi session for this conversation").setDMPermission(true),
  new SlashCommandBuilder().setName("abort").setDescription("Abort the current Pi run").setDMPermission(true),
  new SlashCommandBuilder()
    .setName("model")
    .setDescription("Set model for this conversation")
    .addStringOption((o) => o.setName("model").setDescription("provider/model-id (optional direct set)").setRequired(false).setAutocomplete(true))
    .setDMPermission(true),
  new SlashCommandBuilder().setName("status").setDescription("Show status for this conversation").setDMPermission(true),
  new SlashCommandBuilder()
    .setName("mentions")
    .setDescription("Require @mention before responding in this conversation")
    .addBooleanOption((o) => o.setName("required").setDescription("true = require @mention").setRequired(true))
    .setDMPermission(true),
  new SlashCommandBuilder()
    .setName("ask")
    .setDescription("Send a prompt to Pi (works in DMs and guilds)")
    .addStringOption((o) => o.setName("prompt").setDescription("What Pi should do").setRequired(true))
    .setDMPermission(true),
  new SlashCommandBuilder().setName("health").setDescription("Show service health + heartbeat").setDMPermission(true),
  new SlashCommandBuilder().setName("whoami").setDescription("Show runtime bot identity and context").setDMPermission(true),
  new SlashCommandBuilder()
    .setName("agent-send")
    .setDescription("Send a prompt to a workspace agent session")
    .addStringOption((o) => o.setName("workspace").setDescription("Target workspace name").setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName("prompt").setDescription("Prompt to send").setRequired(true))
    .setDMPermission(true),
  new SlashCommandBuilder()
    .setName("agent-inbox")
    .setDescription("Inspect workspace agent queue messages")
    .addStringOption((o) => o.setName("workspace").setDescription("Filter by target workspace").setRequired(false).setAutocomplete(true))
    .addStringOption((o) =>
      o
        .setName("status")
        .setDescription("Filter by message status")
        .setRequired(false)
        .addChoices(
          { name: "pending", value: "pending" },
          { name: "processing", value: "processing" },
          { name: "done", value: "done" },
          { name: "failed", value: "failed" },
        ),
    )
    .addIntegerOption((o) => o.setName("limit").setDescription("Max rows (1-50)").setRequired(false))
    .addStringOption((o) =>
      o
        .setName("action")
        .setDescription("Optional action to perform on a queue message")
        .setRequired(false)
        .addChoices({ name: "ack", value: "ack" }, { name: "retry", value: "retry" }),
    )
    .addIntegerOption((o) => o.setName("id").setDescription("Queue message id for action").setRequired(false))
    .setDMPermission(true),
  new SlashCommandBuilder()
    .setName("agent-broadcast")
    .setDescription("Broadcast a prompt to multiple workspace agents")
    .addStringOption((o) => o.setName("workspaces").setDescription("Comma-separated workspace names").setRequired(true))
    .addStringOption((o) => o.setName("prompt").setDescription("Prompt to send to each workspace").setRequired(true))
    .setDMPermission(true),
  new SlashCommandBuilder()
    .setName("schedule")
    .setDescription("Create, list, delete, or run scheduled jobs")
    .addSubcommand((s) =>
      s
        .setName("create")
        .setDescription("Create a scheduled job")
        .addStringOption((o) => o.setName("name").setDescription("Human-friendly name").setRequired(true))
        .addStringOption((o) => o.setName("cron").setDescription("Cron expression for recurring jobs").setRequired(false))
        .addStringOption((o) => o.setName("runat").setDescription("ISO datetime for one-off run").setRequired(false))
        .addStringOption((o) => o.setName("payload").setDescription("JSON payload (optional)").setRequired(false)),
    )
    .addSubcommand((s) => s.setName("list").setDescription("List scheduled jobs").addIntegerOption((o) => o.setName("limit").setDescription("Max rows (1-50)").setRequired(false)))
    .addSubcommand((s) =>
      s
        .setName("delete")
        .setDescription("Delete a scheduled job")
        .addStringOption((o) => o.setName("id").setDescription("Schedule id").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) =>
      s
        .setName("run-now")
        .setDescription("Run a scheduled job immediately")
        .addStringOption((o) => o.setName("id").setDescription("Schedule id").setRequired(true).setAutocomplete(true)),
    )
    .setDMPermission(true),
  new SlashCommandBuilder().setName("help").setDescription("Show quick usage and controls").setDMPermission(true),
  new SlashCommandBuilder()
    .setName("workspace")
    .setDescription("Create/list/bind workspaces")
    .addSubcommand((s) =>
      s
        .setName("create")
        .setDescription("Create or update a named workspace")
        .addStringOption((o) => o.setName("name").setDescription("Workspace name").setRequired(true).setAutocomplete(true))
        .addStringOption((o) => o.setName("path").setDescription("Absolute or relative path").setRequired(true))
        .addStringOption((o) => o.setName("description").setDescription("Optional description").setRequired(false)),
    )
    .addSubcommand((s) => s.setName("list").setDescription("List known workspaces"))
    .addSubcommand((s) =>
      s
        .setName("bind")
        .setDescription("Bind this conversation to a workspace")
        .addStringOption((o) => o.setName("name").setDescription("Workspace name").setRequired(true).setAutocomplete(true)),
    )
    .addSubcommand((s) => s.setName("show").setDescription("Show workspace bound to this conversation"))
    .addSubcommand((s) => s.setName("unbind").setDescription("Unbind workspace from this conversation"))
    .addSubcommand((s) =>
      s
        .setName("delete")
        .setDescription("Delete a workspace by name")
        .addStringOption((o) => o.setName("name").setDescription("Workspace name").setRequired(true).setAutocomplete(true)),
    )
    .setDMPermission(true),
];

export const BASE_COMMAND_NAMES = new Set(BASE_COMMANDS.map((c) => c.toJSON().name));
