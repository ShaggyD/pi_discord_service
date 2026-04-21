import fs from "fs-extra";
import path from "node:path";
import {
  AuthStorage,
  createAgentSession,
  createReadOnlyTools,
  DefaultResourceLoader,
  ModelRegistry,
  SessionManager,
  type AgentSession,
  type AgentSessionEvent,
} from "@mariozechner/pi-coding-agent";
import type { AppConfig } from "./config.js";
import type { StateStore, ThreadSessionRecord, WorkspaceRecord } from "./store.js";
import type { EventLog } from "./event-log.js";
import {
  buildPromptImages,
  buildPromptWithFiles,
  type InlineFileAttachment,
  type InlineImageAttachment,
} from "./pi-session/attachments.js";

export class BusySessionError extends Error {
  constructor() {
    super("session_busy");
  }
}

export interface ReplyMeta {
  model: string;
  thinkingLevel: string;
  contextUsage: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  } | null;
}

export interface RunPromptResult {
  text: string;
  meta: ReplyMeta;
}

export class RunawayAbortError extends Error {
  constructor(
    public readonly reason: "timeout" | "max_steps",
    public readonly meta: ReplyMeta,
  ) {
    super(`runaway_abort:${reason}`);
  }
}

interface RunCallbacks {
  onTextDelta: (fullText: string) => Promise<void>;
}


interface RunPromptOptions {
  imagePaths?: string[];
  filePaths?: string[];
  inlineImages?: InlineImageAttachment[];
  inlineFiles?: InlineFileAttachment[];
}

type BusyQueueMode = "steer" | "followUp";

export interface ThreadIdentity {
  threadId: string;
  guildId: string;
  channelId: string;
}

interface SessionHandle {
  session: AgentSession;
  record: ThreadSessionRecord;
  busy: boolean;
}

const UI_PROMPT_CONTEXT = `
You are responding in Discord. Prefer clear, readable Markdown formatting:
- Use short section headers (## / ###)
- Use bullet lists for steps and key points
- Use **bold** for key labels and _italics_ sparingly
- Use fenced code blocks for commands/code/output
- Keep paragraphs short and scannable

When helpful, you may end your response with a structured UI suggestion block for Discord.
Only emit this when a short guided user response would unblock progress.

Format (must be exact fenced block with JSON):
\`\`\`ui-prompt
{"question":"...","kind":"yes_no|single_choice","options":["..."],"allowCustom":true}
\`\`\`

Rules:
- Keep options concise.
- yes_no should usually use options ["Yes", "No"].
- Always set allowCustom=true unless impossible.
- Never rely on buttons exclusively; user free-text input always works.
`;

export class PiSessionService {
  private readonly authStorage = AuthStorage.create();
  private readonly modelRegistry = ModelRegistry.create(this.authStorage);
  private readonly handles = new Map<string, SessionHandle>();

  constructor(
    private readonly config: AppConfig,
    private readonly stateStore: StateStore,
    private readonly eventLog: EventLog,
  ) {}

  async abort(threadId: string): Promise<boolean> {
    const handle = this.handles.get(threadId);
    if (!handle) return false;
    await handle.session.abort();
    this.eventLog.warn("Abort requested", threadId);
    return true;
  }

  /** End a session completely: dispose handle, remove from memory, delete the persisted record. */
  async endSession(threadId: string): Promise<void> {
    const handle = this.handles.get(threadId);
    if (handle) {
      await handle.session.abort().catch(() => {});
      handle.session.dispose();
      this.handles.delete(threadId);
    }
    await this.stateStore.deleteThread(threadId);
    this.eventLog.info(`Session ended and removed: ${threadId}`);
  }

  async newSession(identity: ThreadIdentity): Promise<void> {
    const existing = this.handles.get(identity.threadId);
    const persisted = await this.stateStore.getThread(identity.threadId);

    const preservedMention = existing?.record.mentionRequired ?? persisted?.mentionRequired;
    const preservedModel = existing?.record.modelRef ?? persisted?.modelRef;
    const preservedWorkspaceName = existing?.record.workspaceName ?? persisted?.workspaceName;

    this.eventLog.info(`newSession preserving: mention=${preservedMention}, model=${preservedModel}, workspace=${preservedWorkspaceName}`, identity.threadId);
    this.eventLog.info(`newSession sources: handle=${existing?.record.mentionRequired}, persisted=${persisted?.mentionRequired}`, identity.threadId);

    if (existing) {
      existing.session.dispose();
      this.handles.delete(identity.threadId);
    }

    await this.stateStore.deleteThread(identity.threadId);

    const baseRecord = await this.prepareRecord(identity, true);
    baseRecord.sessionFile = undefined;
    baseRecord.modelRef = preservedModel;
    baseRecord.mentionRequired = preservedMention ?? this.defaultMentionRequired(identity.threadId);

    if (preservedWorkspaceName) {
      const workspace = await this.stateStore.getWorkspace(preservedWorkspaceName);
      if (workspace) {
        baseRecord.workspaceName = preservedWorkspaceName;
        baseRecord.workspaceCwd = workspace.path;
      }
    }

    baseRecord.updatedAt = new Date().toISOString();
    await fs.ensureDir(baseRecord.workspaceCwd);
    await this.stateStore.upsertThread(baseRecord);

    const handle = await this.getOrCreateHandle(identity);
    this.eventLog.info("Started new session", handle.record.threadId);
  }

  async setModel(identity: ThreadIdentity, modelRef: string): Promise<void> {
    const handle = await this.getOrCreateHandle(identity);
    const model = this.resolveModel(modelRef);
    if (!model) {
      throw new Error(`Unknown model: ${modelRef}`);
    }
    await handle.session.setModel(model);
    handle.record.modelRef = modelRef;
    handle.record.updatedAt = new Date().toISOString();
    await this.stateStore.upsertThread(handle.record);
    this.eventLog.info(`Switched model to ${modelRef}`, identity.threadId);
  }

  async setMentionRequired(identity: ThreadIdentity, required: boolean): Promise<void> {
    const existing = this.handles.get(identity.threadId);
    if (existing) {
      existing.record.mentionRequired = required;
      existing.record.updatedAt = new Date().toISOString();
      await this.stateStore.upsertThread(existing.record);
      this.eventLog.info(`Mention requirement set to ${required}`, identity.threadId);
      return;
    }

    const record = await this.prepareRecord(identity);
    record.mentionRequired = required;
    record.updatedAt = new Date().toISOString();
    await this.stateStore.upsertThread(record);
    this.eventLog.info(`Mention requirement set to ${required}`, identity.threadId);
  }

  async getMentionRequired(identity: ThreadIdentity): Promise<boolean> {
    const existing = this.handles.get(identity.threadId);
    if (existing) {
      return existing.record.mentionRequired ?? this.defaultMentionRequired(identity.threadId);
    }

    const fromState = await this.stateStore.getThread(identity.threadId);
    if (fromState) {
      return fromState.mentionRequired ?? this.defaultMentionRequired(identity.threadId);
    }

    return this.defaultMentionRequired(identity.threadId);
  }

  async createWorkspace(name: string, workspacePath: string, description?: string): Promise<WorkspaceRecord> {
    const normalizedName = name.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,40}$/.test(normalizedName)) {
      throw new Error("Workspace name must be 2-40 chars: a-z, 0-9, _ or -");
    }

    const resolvedPath = path.resolve(workspacePath);
    await fs.ensureDir(resolvedPath);

    const record: WorkspaceRecord = {
      name: normalizedName,
      path: resolvedPath,
      description: description?.trim() || undefined,
      updatedAt: new Date().toISOString(),
    };

    await this.stateStore.upsertWorkspace(record);
    this.eventLog.info(`Workspace upserted: ${normalizedName} -> ${resolvedPath}`);
    return record;
  }

  async deleteWorkspace(name: string): Promise<void> {
    const normalizedName = name.trim().toLowerCase();
    await this.stateStore.deleteWorkspace(normalizedName);

    for (const [threadId, handle] of this.handles.entries()) {
      if (handle.record.workspaceName === normalizedName) {
        handle.session.dispose();
        this.handles.delete(threadId);
      }
    }

    this.eventLog.warn(`Workspace deleted: ${normalizedName}`);
  }

  async listWorkspaces(): Promise<WorkspaceRecord[]> {
    return this.stateStore.listWorkspaces();
  }

  async bindWorkspaceByThreadId(threadId: string, workspaceName: string): Promise<void> {
    const existing = this.handles.get(threadId);
    if (existing) {
      return this.bindWorkspace(
        { threadId, guildId: existing.record.guildId, channelId: existing.record.channelId },
        workspaceName,
      );
    }

    const fromState = await this.stateStore.getThread(threadId);
    if (!fromState) {
      throw new Error(`Unknown session: ${threadId}`);
    }

    return this.bindWorkspace(
      { threadId, guildId: fromState.guildId, channelId: fromState.channelId },
      workspaceName,
    );
  }

  async unbindWorkspaceByThreadId(threadId: string): Promise<void> {
    const existing = this.handles.get(threadId);
    if (existing) {
      return this.unbindWorkspace({ threadId, guildId: existing.record.guildId, channelId: existing.record.channelId });
    }

    const fromState = await this.stateStore.getThread(threadId);
    if (!fromState) {
      throw new Error(`Unknown session: ${threadId}`);
    }

    return this.unbindWorkspace({ threadId, guildId: fromState.guildId, channelId: fromState.channelId });
  }

  async bindWorkspace(identity: ThreadIdentity, workspaceName: string): Promise<void> {
    const name = workspaceName.trim().toLowerCase();
    const workspace = await this.stateStore.getWorkspace(name);
    if (!workspace) {
      throw new Error(`Unknown workspace: ${name}`);
    }

    const existing = this.handles.get(identity.threadId);
    if (existing) {
      existing.session.dispose();
      this.handles.delete(identity.threadId);
    }

    const record = await this.prepareRecord(identity);
    record.workspaceName = name;
    record.workspaceCwd = workspace.path;
    record.sessionFile = undefined;
    record.updatedAt = new Date().toISOString();
    await this.stateStore.upsertThread(record);

    this.eventLog.info(`Workspace bound: ${name}`, identity.threadId);
  }

  async unbindWorkspace(identity: ThreadIdentity): Promise<void> {
    const existing = this.handles.get(identity.threadId);
    if (existing) {
      existing.session.dispose();
      this.handles.delete(identity.threadId);
    }

    const record = await this.prepareRecord(identity);
    record.workspaceName = undefined;
    record.workspaceCwd = this.getDefaultWorkspaceCwd(identity);
    record.sessionFile = undefined;
    record.updatedAt = new Date().toISOString();
    await fs.ensureDir(record.workspaceCwd);
    await this.stateStore.upsertThread(record);

    this.eventLog.info("Workspace unbound (using default conversation workspace)", identity.threadId);
  }

  async getWorkspaceBinding(threadId: string): Promise<{ workspaceName?: string; workspaceCwd?: string }> {
    const handle = this.handles.get(threadId);
    if (handle) {
      return {
        workspaceName: handle.record.workspaceName,
        workspaceCwd: handle.record.workspaceCwd,
      };
    }

    const fromState = await this.stateStore.getThread(threadId);
    if (!fromState) return {};

    return {
      workspaceName: fromState.workspaceName,
      workspaceCwd: fromState.workspaceCwd,
    };
  }

  async runWorkspacePrompt(
    workspaceName: string,
    prompt: string,
    callbacks: RunCallbacks,
    options?: RunPromptOptions,
  ): Promise<RunPromptResult> {
    const name = workspaceName.trim().toLowerCase();
    const workspace = await this.stateStore.getWorkspace(name);
    if (!workspace) {
      throw new Error(`Unknown workspace: ${name}`);
    }

    const identity = this.getWorkspaceAgentIdentity(name);
    const existing = this.handles.get(identity.threadId);
    if (existing && existing.record.workspaceName !== name) {
      existing.session.dispose();
      this.handles.delete(identity.threadId);
    }

    const previous = await this.stateStore.getThread(identity.threadId);
    const record: ThreadSessionRecord = {
      threadId: identity.threadId,
      guildId: identity.guildId,
      channelId: identity.channelId,
      workspaceName: name,
      workspaceCwd: workspace.path,
      mentionRequired: false,
      modelRef: previous?.modelRef,
      sessionFile:
        previous?.workspaceName === name && previous.workspaceCwd === workspace.path
          ? previous.sessionFile
          : undefined,
      updatedAt: new Date().toISOString(),
    };
    await fs.ensureDir(record.workspaceCwd);
    await this.stateStore.upsertThread(record);

    return this.runPrompt(identity, prompt, callbacks, options);
  }

  async queueBusyPromptByThreadId(threadId: string, prompt: string, mode: BusyQueueMode): Promise<void> {
    const handle = this.handles.get(threadId);
    if (!handle) {
      throw new Error(`No in-memory session for ${threadId}`);
    }
    if (!handle.busy) {
      throw new Error("Session is not currently busy");
    }

    if (mode === "steer") {
      await handle.session.steer(prompt);
      this.eventLog.info("Queued steering prompt", threadId);
      return;
    }

    await handle.session.followUp(prompt);
    this.eventLog.info("Queued follow-up prompt", threadId);
  }

  async runPromptByThreadId(
    threadId: string,
    prompt: string,
    callbacks: RunCallbacks,
    options?: RunPromptOptions,
  ): Promise<RunPromptResult> {
    const existing = this.handles.get(threadId);
    if (existing) {
      const identity: ThreadIdentity = {
        threadId: existing.record.threadId,
        guildId: existing.record.guildId,
        channelId: existing.record.channelId,
      };
      return this.runPrompt(identity, prompt, callbacks, options);
    }

    const fromState = await this.stateStore.getThread(threadId);
    if (!fromState) {
      throw new Error(`Unknown session: ${threadId}`);
    }

    return this.runPrompt(
      {
        threadId: fromState.threadId,
        guildId: fromState.guildId,
        channelId: fromState.channelId,
      },
      prompt,
      callbacks,
      options,
    );
  }

  async runPrompt(
    identity: ThreadIdentity,
    prompt: string,
    callbacks: RunCallbacks,
    options?: RunPromptOptions,
  ): Promise<RunPromptResult> {
    const handle = await this.getOrCreateHandle(identity);
    if (handle.busy) {
      throw new BusySessionError();
    }

    handle.busy = true;
    let output = "";
    let stepCount = 0;
    let runawayReason: "timeout" | "max_steps" | undefined;

    const timeout = setTimeout(async () => {
      runawayReason = "timeout";
      this.eventLog.warn(`Run aborted: timeout (${this.config.runTimeoutMs}ms)`, identity.threadId);
      await handle.session.abort();
    }, this.config.runTimeoutMs);

    const unsubscribe = handle.session.subscribe((event: AgentSessionEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
        output += event.assistantMessageEvent.delta;
        void callbacks.onTextDelta(output);
      }
      if (event.type === "turn_end") {
        stepCount += 1;
        if (stepCount >= this.config.maxSteps && !runawayReason) {
          runawayReason = "max_steps";
          this.eventLog.warn(`Run aborted: max steps (${this.config.maxSteps})`, identity.threadId);
          void handle.session.abort();
        }
      }
    });

    try {
      this.eventLog.info("Prompt start", identity.threadId);
      const images = await buildPromptImages(
        handle.record.workspaceCwd,
        options?.imagePaths ?? [],
        options?.inlineImages ?? [],
      );
      const enrichedPrompt = await buildPromptWithFiles(
        handle.record.workspaceCwd,
        prompt,
        options?.filePaths ?? [],
        options?.inlineFiles ?? [],
      );
      await handle.session.prompt(enrichedPrompt, images.length ? { images } : undefined);
      this.eventLog.info("Prompt end", identity.threadId);
      const meta = this.getReplyMeta(handle);
      if (runawayReason) {
        throw new RunawayAbortError(runawayReason, meta);
      }
      return { text: output || "(no output)", meta };
    } finally {
      clearTimeout(timeout);
      unsubscribe();
      handle.busy = false;
      handle.record.sessionFile = handle.session.sessionFile;
      handle.record.updatedAt = new Date().toISOString();
      await this.stateStore.upsertThread(handle.record);
    }
  }

  getOpenSessionCount(): number {
    return this.handles.size;
  }

  async getKnownSessionCount(): Promise<number> {
    const rows = await this.stateStore.listThreads();
    return rows.length;
  }

  getBusySessionCount(): number {
    return [...this.handles.values()].filter((h) => h.busy).length;
  }

  listStatuses(): Array<{ threadId: string; busy: boolean; model?: string; updatedAt: string }> {
    return [...this.handles.values()].map((h) => ({
      threadId: h.record.threadId,
      busy: h.busy,
      model: h.record.modelRef,
      updatedAt: h.record.updatedAt,
    }));
  }

  async listKnownStatuses(): Promise<Array<{ threadId: string; busy: boolean; model?: string; updatedAt: string; active: boolean }>> {
    const fromState = await this.stateStore.listThreads();
    const byId = new Map<string, { threadId: string; busy: boolean; model?: string; updatedAt: string; active: boolean }>();

    for (const row of fromState) {
      byId.set(row.threadId, {
        threadId: row.threadId,
        busy: false,
        model: row.modelRef,
        updatedAt: row.updatedAt,
        active: false,
      });
    }

    for (const h of this.handles.values()) {
      byId.set(h.record.threadId, {
        threadId: h.record.threadId,
        busy: h.busy,
        model: h.record.modelRef,
        updatedAt: h.record.updatedAt,
        active: true,
      });
    }

    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listAvailableModels(): Promise<string[]> {
    const available = await this.modelRegistry.getAvailable();
    return available.map((m) => `${m.provider}/${m.id}`);
  }

  async listAvailableProviders(): Promise<string[]> {
    const available = await this.modelRegistry.getAvailable();
    const providers = new Set(available.map((m) => m.provider));
    return Array.from(providers).sort();
  }

  async listModelsForProvider(provider: string): Promise<Array<{id: string; name: string; provider: string}>> {
    const available = await this.modelRegistry.getAvailable();
    return available
      .filter((m) => m.provider === provider)
      .map((m) => ({ id: m.id, name: m.name || m.id, provider: m.provider }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getThreadMeta(threadId: string): ReplyMeta | undefined {
    const handle = this.handles.get(threadId);
    if (!handle) return undefined;
    return this.getReplyMeta(handle);
  }

  getStatus(threadId: string): {
    active: boolean;
    busy: boolean;
    model?: string;
    thinkingLevel?: string;
    contextPercent?: number | null;
    mentionRequired?: boolean;
  } {
    const handle = this.handles.get(threadId);
    if (!handle) return { active: false, busy: false };
    const meta = this.getReplyMeta(handle);
    return {
      active: true,
      busy: handle.busy,
      model: meta.model,
      thinkingLevel: meta.thinkingLevel,
      contextPercent: meta.contextUsage?.percent ?? null,
      mentionRequired: handle.record.mentionRequired ?? this.defaultMentionRequired(threadId),
    };
  }

  private async getOrCreateHandle(identity: ThreadIdentity, opts?: { forceNew?: boolean }): Promise<SessionHandle> {
    const existing = this.handles.get(identity.threadId);
    if (existing && !opts?.forceNew) return existing;

    const record = await this.prepareRecord(identity, opts?.forceNew);
    const manager = record.sessionFile && !opts?.forceNew
      ? SessionManager.open(record.sessionFile)
      : SessionManager.create(record.workspaceCwd);

    const loader = new DefaultResourceLoader({
      cwd: record.workspaceCwd,
      agentsFilesOverride: (current) => ({
        agentsFiles: [
          ...current.agentsFiles,
          {
            path: `${record.workspaceCwd}/.pi/AGENTS_UI_PROMPTS.md`,
            content: UI_PROMPT_CONTEXT,
          },
        ],
      }),
    });
    await loader.reload();

    const sessionResult = await createAgentSession({
      cwd: record.workspaceCwd,
      sessionManager: manager,
      authStorage: this.authStorage,
      modelRegistry: this.modelRegistry,
      tools: createReadOnlyTools(record.workspaceCwd),
      resourceLoader: loader,
    });

    const modelRef = record.modelRef ?? this.getDefaultModelRef();
    if (modelRef) {
      const model = this.resolveModel(modelRef);
      if (model) {
        await sessionResult.session.setModel(model);
        record.modelRef = modelRef;
      }
    }

    record.sessionFile = sessionResult.session.sessionFile;
    record.updatedAt = new Date().toISOString();

    const handle: SessionHandle = { session: sessionResult.session, record, busy: false };
    this.handles.set(identity.threadId, handle);
    await this.stateStore.upsertThread(record);
    this.eventLog.info(record.sessionFile ? "Session ready" : "Session ready (in-memory?)", identity.threadId);
    return handle;
  }

  private async prepareRecord(identity: ThreadIdentity, forceNew = false): Promise<ThreadSessionRecord> {
    const defaultWorkspaceCwd = this.getDefaultWorkspaceCwd(identity);

    if (!forceNew) {
      const fromState = await this.stateStore.getThread(identity.threadId);
      if (fromState) {
        if (fromState.sessionFile && !(await fs.pathExists(fromState.sessionFile))) {
          fromState.sessionFile = undefined;
        }

        let workspaceCwd = fromState.workspaceCwd || defaultWorkspaceCwd;
        if (fromState.workspaceName) {
          const workspace = await this.stateStore.getWorkspace(fromState.workspaceName);
          if (workspace) {
            workspaceCwd = workspace.path;
          } else {
            fromState.workspaceName = undefined;
          }
        }
        await fs.ensureDir(workspaceCwd);

        return {
          ...fromState,
          guildId: identity.guildId,
          channelId: identity.channelId,
          workspaceCwd,
          mentionRequired:
            fromState.mentionRequired ?? this.defaultMentionRequired(identity.threadId),
        };
      }
    }

    await fs.ensureDir(defaultWorkspaceCwd);
    return {
      threadId: identity.threadId,
      guildId: identity.guildId,
      channelId: identity.channelId,
      workspaceCwd: defaultWorkspaceCwd,
      workspaceName: undefined,
      mentionRequired: this.defaultMentionRequired(identity.threadId),
      updatedAt: new Date().toISOString(),
    };
  }

  private getDefaultWorkspaceCwd(identity: ThreadIdentity): string {
    return path.join(this.config.workspacesDir, identity.guildId, identity.threadId);
  }

  private getWorkspaceAgentIdentity(workspaceName: string): ThreadIdentity {
    const name = workspaceName.trim().toLowerCase();
    return {
      threadId: `workspace-agent:${name}`,
      guildId: "workspace-agent",
      channelId: name,
    };
  }

  private defaultMentionRequired(threadId: string): boolean {
    // DMs and thread conversations default to no-mention mode.
    // Top-level guild channels default to mention-required to avoid noisy auto-replies.
    return threadId.startsWith("channel-");
  }

  private resolveModel(modelRef: string) {
    const slash = modelRef.indexOf("/");
    if (slash === -1) return undefined;
    const provider = modelRef.slice(0, slash);
    const modelId = modelRef.slice(slash + 1);
    return this.modelRegistry.find(provider, modelId);
  }

  private getReplyMeta(handle: SessionHandle): ReplyMeta {
    const model = handle.session.model;
    const modelRef = model ? `${model.provider}/${model.id}` : (handle.record.modelRef ?? "(auto)");
    const usage = handle.session.getContextUsage();
    return {
      model: modelRef,
      thinkingLevel: handle.session.thinkingLevel,
      contextUsage: usage
        ? {
            tokens: usage.tokens,
            contextWindow: usage.contextWindow,
            percent: usage.percent,
          }
        : null,
    };
  }

  private getDefaultModelRef(): string | undefined {
    if (!this.config.defaultModelProvider || !this.config.defaultModelId) {
      return undefined;
    }
    return `${this.config.defaultModelProvider}/${this.config.defaultModelId}`;
  }
}
