import { ActionRowBuilder, StringSelectMenuBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction } from "discord.js";
import { BusySessionError, RunawayAbortError, type ReplyMeta, type ThreadIdentity } from "../pi-session.js";

export interface SlashHandlersAdapter {
  getIdentityFromInteraction(interaction: ChatInputCommandInteraction): ThreadIdentity;
  formatStatusText(identity: ThreadIdentity): Promise<string>;
  buildCommandActionRows(mentionRequired: boolean): any[];
  renderReplyWithSuggestion(identity: ThreadIdentity, text: string, meta: ReplyMeta): { content: string; components: readonly any[] };
  editInteractionWithContinuation(
    interaction: { editReply: (options: any) => Promise<any>; followUp: (options: any) => Promise<any> },
    payload: { content: string; components?: readonly any[] },
  ): Promise<void>;
  registerBusyPrompt(identity: ThreadIdentity, prompt: string): string;
  buildBusyPromptActionRows(busyPromptId: string): any[];

  dynamicPromptCommands: Map<string, string>;
  sessions: any;
  heartbeat: any;
  queue: any;
  client: any;
  config: { discordClientId: string };
}

export function createSlashHandlers(adapter: SlashHandlersAdapter) {
  const handleAutocomplete = async (interaction: AutocompleteInteraction): Promise<void> => {
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value ?? "").toLowerCase();

    if (interaction.commandName === "model" && focused.name === "model") {
      const models = await adapter.sessions.listAvailableModels();
      const choices = models
        .filter((m: string) => m.toLowerCase().includes(query))
        .slice(0, 25)
        .map((m: string) => ({ name: m, value: m }));
      await interaction.respond(choices);
      return;
    }

    if (
      (interaction.commandName === "workspace" && focused.name === "name") ||
      (interaction.commandName === "agent-send" && focused.name === "workspace") ||
      (interaction.commandName === "agent-inbox" && focused.name === "workspace")
    ) {
      const workspaces = await adapter.sessions.listWorkspaces();
      const choices = workspaces
        .filter((w: any) => w.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((w: any) => ({
          name: w.description ? `${w.name} — ${w.description}`.slice(0, 100) : w.name,
          value: w.name,
        }));
      await interaction.respond(choices);
      return;
    }

    await interaction.respond([]);
  };

  const handleSlashCommand = async (interaction: ChatInputCommandInteraction): Promise<void> => {
    const identity = adapter.getIdentityFromInteraction(interaction);
    const ephemeral = Boolean(interaction.guildId);

    switch (interaction.commandName) {
      case "new": {
        await interaction.deferReply({ ephemeral });
        await adapter.sessions.newSession(identity);
        await interaction.editReply("Started a fresh session for this conversation.");
        return;
      }
      case "abort": {
        await interaction.deferReply({ ephemeral });
        const aborted = await adapter.sessions.abort(identity.threadId);
        await interaction.editReply(aborted ? "Abort signal sent." : "No active session in memory.");
        return;
      }
      case "model": {
        const directModel = interaction.options.getString("model")?.trim();
        await interaction.deferReply({ ephemeral });

        if (directModel) {
          await adapter.sessions.setModel(identity, directModel);
          await interaction.editReply(`✅ Model set to **${directModel}**`);
          return;
        }

        const providers = await adapter.sessions.listAvailableProviders();
        if (providers.length === 0) {
          await interaction.editReply("No active providers found. Please configure API keys first.");
          return;
        }

        const providerOptions = providers.slice(0, 25).map((p: string) => ({ label: p, value: p }));
        const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`model:provider:${identity.threadId}`)
            .setPlaceholder("Select a provider...")
            .addOptions(providerOptions),
        );

        await interaction.editReply({
          content: `**Select Model Provider**\nFound ${providers.length} active provider${providers.length !== 1 ? "s" : ""}.`,
          components: [row],
        });
        return;
      }
      case "status": {
        await interaction.deferReply({ ephemeral });
        const mentionRequired = await adapter.sessions.getMentionRequired(identity);
        await interaction.editReply({
          content: await adapter.formatStatusText(identity),
          components: adapter.buildCommandActionRows(mentionRequired),
        });
        return;
      }
      case "mentions": {
        const required = interaction.options.getBoolean("required", true);
        await interaction.deferReply({ ephemeral });
        await adapter.sessions.setMentionRequired(identity, required);
        await interaction.editReply(`mention_required set to ${required} for this conversation.`);
        return;
      }
      case "ask": {
        const prompt = interaction.options.getString("prompt", true).trim();
        await interaction.deferReply({ ephemeral });
        try {
          const final = await adapter.sessions.runPrompt(identity, prompt, { onTextDelta: async () => {} });
          const rendered = adapter.renderReplyWithSuggestion(identity, final.text, final.meta);
          await adapter.editInteractionWithContinuation(interaction, rendered);
        } catch (error) {
          if (error instanceof BusySessionError) {
            const busyId = adapter.registerBusyPrompt(identity, prompt);
            await interaction.editReply({
              content: "I am already processing a request. Queue this prompt for later or steer the current run?",
              components: adapter.buildBusyPromptActionRows(busyId),
            });
            return;
          }
          if (error instanceof RunawayAbortError) {
            await interaction.editReply(
              error.reason === "timeout" ? "Stopped: run exceeded timeout limit." : "Stopped: run exceeded max step limit.",
            );
            return;
          }
          const messageText = error instanceof Error ? error.message : String(error);
          await interaction.editReply(`Error: ${messageText}`);
        }
        return;
      }
      case "health": {
        await interaction.deferReply({ ephemeral });
        const health = adapter.heartbeat.getHealthSnapshot();
        const counts = adapter.queue.getStatusCounts();
        const lastBeatMs = health.lastHeartbeatAt ? Date.now() - new Date(health.lastHeartbeatAt).getTime() : Number.POSITIVE_INFINITY;
        const stale = !Number.isFinite(lastBeatMs) || lastBeatMs > 90_000;

        await interaction.editReply([
          "## Service Health",
          `- **Status:** ${stale ? "degraded" : "ok"}`,
          `- **Open sessions:** ${health.openSessions}`,
          `- **Busy sessions:** ${health.busySessions}`,
          `- **Queue depth:** ${health.queueDepth}`,
          `- **Queue failed:** ${counts.failed}`,
          `- **Last heartbeat:** \`${health.lastHeartbeatAt ?? "never"}\``,
          `- **Next heartbeat:** \`${health.nextHeartbeatAt}\``,
          `- **Time until next heartbeat:** \`${health.msUntilNextHeartbeat}ms\``,
          stale ? `- **Reason:** heartbeat stale (${Math.round(lastBeatMs / 1000)}s since last beat)` : "",
        ].filter(Boolean).join("\n"));
        return;
      }
      case "help": {
        await interaction.deferReply({ ephemeral });
        await interaction.editReply([
          "## Quick Start",
          "- `/ask` to send a prompt",
          "- `/status` to see model/thinking/context and controls",
          "- `/mentions required:false` for always-on replies in this channel",
          "",
          "## Workspace",
          "- `/workspace create name:<name> path:<path>`",
          "- `/workspace bind name:<name>`",
          "- `/workspace show`",
          "",
          "## Workspace Agents",
          "- `/agent-send workspace:<name> prompt:<text>`",
          "- `/agent-broadcast workspaces:<csv> prompt:<text>`",
          "- `/agent-inbox [workspace] [status] [limit]`",
          "- `/agent-inbox action:ack|retry id:<queue_id>`",
          "",
          "## Buttons",
          "- **Ask** opens a modal input",
          "- **Refresh** updates status",
          "- **Mentions ON/OFF** toggles mention gating",
          "- **New** starts a fresh session",
          "- **Abort** stops active run",
        ].join("\n"));
        return;
      }
      case "workspace":
      case "agent-send":
      case "agent-broadcast":
      case "agent-inbox":
      case "whoami":
      default:
        break;
    }

    return handleRemainingSlashCommands(interaction, identity, ephemeral);
  };

  const handleRemainingSlashCommands = async (
    interaction: ChatInputCommandInteraction,
    identity: ThreadIdentity,
    ephemeral: boolean,
  ): Promise<void> => {
    if (interaction.commandName === "workspace") {
      const sub = interaction.options.getSubcommand(true);
      await interaction.deferReply({ ephemeral });

      if (sub === "create") {
        const name = interaction.options.getString("name", true);
        const workspacePath = interaction.options.getString("path", true);
        const description = interaction.options.getString("description") ?? undefined;
        const ws = await adapter.sessions.createWorkspace(name, workspacePath, description);
        await interaction.editReply(["## Workspace Saved", `- **Name:** \`${ws.name}\``, `- **Path:** \`${ws.path}\``, `- **Description:** ${ws.description ?? "(none)"}`].join("\n"));
        return;
      }

      if (sub === "list") {
        const list = await adapter.sessions.listWorkspaces();
        await interaction.editReply(list.length ? ["## Workspaces", ...list.map((w: any) => `- \`${w.name}\` → \`${w.path}\`${w.description ? ` — ${w.description}` : ""}`)].join("\n") : "No workspaces configured yet.");
        return;
      }

      if (sub === "bind") {
        const name = interaction.options.getString("name", true);
        await adapter.sessions.bindWorkspace(identity, name);
        await interaction.editReply(`Bound this conversation to workspace \`${name.toLowerCase()}\`.`);
        return;
      }

      if (sub === "show") {
        const binding = await adapter.sessions.getWorkspaceBinding(identity.threadId);
        await interaction.editReply(["## Workspace Binding", `- **Workspace:** ${binding.workspaceName ? `\`${binding.workspaceName}\`` : "(default conversation workspace)"}`, `- **Path:** \`${binding.workspaceCwd ?? "unknown"}\``].join("\n"));
        return;
      }

      if (sub === "unbind") {
        await adapter.sessions.unbindWorkspace(identity);
        await interaction.editReply("Workspace unbound for this conversation.");
        return;
      }

      if (sub === "delete") {
        const name = interaction.options.getString("name", true);
        await adapter.sessions.deleteWorkspace(name);
        await interaction.editReply(`Deleted workspace \`${name.toLowerCase()}\`.`);
        return;
      }

      await interaction.editReply("Unknown workspace subcommand");
      return;
    }

    if (interaction.commandName === "agent-send") {
      const workspace = interaction.options.getString("workspace", true).trim().toLowerCase();
      const prompt = interaction.options.getString("prompt", true).trim();
      await interaction.deferReply({ ephemeral });
      if (!prompt) return void await interaction.editReply("Prompt cannot be empty.");
      const binding = await adapter.sessions.getWorkspaceBinding(identity.threadId);
      const fromWorkspace = binding.workspaceName ?? `thread:${identity.threadId}`;
      const id = adapter.queue.enqueue(fromWorkspace, workspace, "workspace_prompt", {
        prompt,
        originThreadId: identity.threadId,
        originGuildId: identity.guildId,
        originChannelId: identity.channelId,
        originUserId: interaction.user.id,
      });
      await interaction.editReply(["## Agent Message Enqueued", `- **Queue id:** \`${id}\``, `- **From:** \`${fromWorkspace}\``, `- **To workspace:** \`${workspace}\``, `- **Prompt:** ${prompt.slice(0, 180)}${prompt.length > 180 ? "…" : ""}`].join("\n"));
      return;
    }

    if (interaction.commandName === "agent-broadcast") {
      const rawWorkspaces = interaction.options.getString("workspaces", true);
      const prompt = interaction.options.getString("prompt", true).trim();
      await interaction.deferReply({ ephemeral });
      if (!prompt) return void await interaction.editReply("Prompt cannot be empty.");

      const targets = [...new Set(rawWorkspaces.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean))].slice(0, 50);
      if (!targets.length) return void await interaction.editReply("Provide at least one workspace name.");
      const known = new Set((await adapter.sessions.listWorkspaces()).map((w: any) => w.name));
      const missing = targets.filter((w) => !known.has(w));
      if (missing.length) return void await interaction.editReply(`Unknown workspace(s): ${missing.map((w) => `\`${w}\``).join(", ")}`);

      const binding = await adapter.sessions.getWorkspaceBinding(identity.threadId);
      const fromWorkspace = binding.workspaceName ?? `thread:${identity.threadId}`;
      const ids = targets.map((workspace) => adapter.queue.enqueue(fromWorkspace, workspace, "workspace_prompt", {
        prompt,
        originThreadId: identity.threadId,
        originGuildId: identity.guildId,
        originChannelId: identity.channelId,
        originUserId: interaction.user.id,
      }));

      await interaction.editReply(["## Agent Broadcast Enqueued", `- **From:** \`${fromWorkspace}\``, `- **Targets:** ${targets.map((w) => `\`${w}\``).join(", ")}`, `- **Queue ids:** ${ids.map((id) => `\`#${id}\``).join(", ")}`, `- **Prompt:** ${prompt.slice(0, 180)}${prompt.length > 180 ? "…" : ""}`].join("\n"));
      return;
    }

    if (interaction.commandName === "agent-inbox") {
      const workspace = interaction.options.getString("workspace")?.trim().toLowerCase();
      const status = interaction.options.getString("status") as "pending" | "processing" | "done" | "failed" | null;
      const limit = Math.max(1, Math.min(50, interaction.options.getInteger("limit") ?? 20));
      const action = interaction.options.getString("action") as "ack" | "retry" | null;
      const id = interaction.options.getInteger("id");
      await interaction.deferReply({ ephemeral });

      if (action && id != null) {
        try {
          if (action === "ack") {
            const ok = adapter.queue.ack(id);
            await interaction.editReply(ok ? `Acknowledged processing message #${id}.` : `Could not ack #${id} (it must currently be in processing state).`);
            return;
          }
          if (action === "retry") {
            adapter.queue.retry(id, 0);
            await interaction.editReply(`Retried message #${id}. It is requeued immediately.`);
            return;
          }
          await interaction.editReply(`Unknown action: ${action}`);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          await interaction.editReply(`Action failed: ${msg}`);
        }
        return;
      }

      const rows = adapter.queue.listMessages({ workspace, statuses: status ? [status] : undefined, limit });
      if (!rows.length) return void await interaction.editReply("No agent inbox messages found for the given filter.");
      const lines = rows.map((m: any) => {
        const summary = m.error ? `error=${m.error.slice(0, 80)}` : `type=${m.message_type}`;
        return `- \`#${m.id}\` [${m.status}] \`${m.from_workspace}\` → \`${m.to_workspace}\` attempts=${m.attempts} ${summary}`;
      });
      await interaction.editReply(["## Agent Inbox", workspace ? `- **Workspace filter:** \`${workspace}\`` : "- **Workspace filter:** (none)", status ? `- **Status filter:** \`${status}\`` : "- **Status filter:** (none)", `- **Rows:** ${rows.length}`, "", ...lines].join("\n"));
      return;
    }

    if (interaction.commandName === "whoami") {
      await interaction.deferReply({ ephemeral });
      await interaction.editReply([
        "## Runtime Identity",
        `- **Bot tag:** \`${adapter.client.user?.tag ?? "unknown"}\``,
        `- **Bot user id:** \`${adapter.client.user?.id ?? "unknown"}\``,
        `- **Application id:** \`${adapter.client.application?.id ?? adapter.config.discordClientId}\``,
        `- **Interaction user id:** \`${interaction.user.id}\``,
        `- **Context:** ${interaction.guildId ? "guild" : "dm"}`,
        `- **Channel id:** \`${interaction.channelId}\``,
        `- **Session key:** \`${identity.threadId}\``,
      ].join("\n"));
      return;
    }

    const templateName = adapter.dynamicPromptCommands.get(interaction.commandName);
    if (!templateName) {
      await interaction.reply({ content: "Unknown command", ephemeral });
      return;
    }

    const extra = interaction.options.getString("input")?.trim();
    const prompt = extra ? `/${templateName}\n\n${extra}` : `/${templateName}`;
    await interaction.deferReply({ ephemeral });

    try {
      const final = await adapter.sessions.runPrompt(identity, prompt, { onTextDelta: async () => {} });
      const rendered = adapter.renderReplyWithSuggestion(identity, final.text, final.meta);
      await adapter.editInteractionWithContinuation(interaction, rendered);
    } catch (error) {
      if (error instanceof BusySessionError) {
        const busyId = adapter.registerBusyPrompt(identity, prompt);
        await interaction.editReply({
          content: "I am already processing a request. Queue this prompt for later or steer the current run?",
          components: adapter.buildBusyPromptActionRows(busyId),
        });
        return;
      }
      const messageText = error instanceof Error ? error.message : String(error);
      await interaction.editReply(`Error: ${messageText}`);
    }
  };

  return { handleAutocomplete, handleSlashCommand };
}
