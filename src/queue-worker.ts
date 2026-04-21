import type { EventLog } from "./event-log.js";
import type { PiSessionService } from "./pi-session.js";
import { SQLiteQueue, type QueueMessage } from "./sqlite-queue.js";

interface WorkspacePromptPayload {
  prompt: string;
  originThreadId?: string;
  originGuildId?: string;
  originChannelId?: string;
  originUserId?: string;
}

export interface WorkspacePromptResultEvent {
  messageId: number;
  fromWorkspace: string;
  toWorkspace: string;
  payload: WorkspacePromptPayload;
  text?: string;
  error?: string;
  finalFailure?: boolean;
}

interface QueueWorkerOptions {
  onWorkspacePromptResult?: (event: WorkspacePromptResultEvent) => Promise<void>;
}

export class QueueWorker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private processing = false;

  constructor(
    private readonly queue: SQLiteQueue,
    private readonly sessions: PiSessionService,
    private readonly log: EventLog,
    private readonly intervalMs = 1500,
    private readonly claimLimit = 5,
    private readonly maxAttempts = 5,
    private readonly options: QueueWorkerOptions = {},
    private readonly leaseTimeoutMs = 10 * 60 * 1000,
  ) {}

  start(): void {
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      const recovered = this.queue.recoverStaleProcessing(this.leaseTimeoutMs);
      if (recovered > 0) {
        this.log.warn(`Recovered ${recovered} stale processing queue message(s)`);
      }

      const claimed = this.queue.claimDue(this.claimLimit);
      for (const msg of claimed) {
        await this.processMessage(msg);
      }
    } finally {
      this.processing = false;
    }
  }

  private async processMessage(message: QueueMessage): Promise<void> {
    try {
      if (message.message_type !== "workspace_prompt") {
        throw new Error(`Unsupported message type: ${message.message_type}`);
      }

      const payload = safeParsePayload(message.payload_json);
      if (!payload) throw new Error("Invalid workspace_prompt payload");
      const prompt = payload.prompt?.trim();
      if (!prompt) throw new Error("Missing prompt in payload");

      const result = await this.sessions.runWorkspacePrompt(
        message.to_workspace,
        prompt,
        { onTextDelta: async () => {} },
      );

      this.queue.complete(message.id);
      await this.notifyWorkspacePromptResult({
        messageId: message.id,
        fromWorkspace: message.from_workspace,
        toWorkspace: message.to_workspace,
        payload,
        text: result.text,
      });
      this.log.info(
        `Queue message ${message.id} complete (${message.to_workspace}) text=${result.text.slice(0, 80).replace(/\s+/g, " ")}`,
        payload.originThreadId,
      );
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      if (message.attempts >= this.maxAttempts) {
        this.queue.markFailed(message.id, err);
        const payload = safeParsePayload(message.payload_json);
        if (payload) {
          await this.notifyWorkspacePromptResult({
            messageId: message.id,
            fromWorkspace: message.from_workspace,
            toWorkspace: message.to_workspace,
            payload,
            error: err,
            finalFailure: true,
          });
        }
        this.log.error(`Queue message ${message.id} dead-lettered after ${message.attempts} attempts: ${err}`);
        return;
      }

      const retryDelayMs = Math.min(120000, 2000 * Math.pow(2, Math.max(0, message.attempts - 1)));
      this.queue.fail(message.id, err, retryDelayMs);
      this.log.warn(`Queue message ${message.id} failed: ${err} (retry in ${Math.round(retryDelayMs / 1000)}s)`);
    }
  }

  private async notifyWorkspacePromptResult(event: WorkspacePromptResultEvent): Promise<void> {
    if (!this.options.onWorkspacePromptResult) return;
    try {
      await this.options.onWorkspacePromptResult(event);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.log.warn(`Workspace prompt result notify failed for ${event.messageId}: ${msg}`);
    }
  }
}

function safeParsePayload(payloadJson: string): WorkspacePromptPayload | undefined {
  try {
    return JSON.parse(payloadJson) as WorkspacePromptPayload;
  } catch {
    return undefined;
  }
}
