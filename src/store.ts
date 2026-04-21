import fs from "fs-extra";

export interface ThreadSessionRecord {
  threadId: string;
  guildId: string;
  channelId: string;
  workspaceCwd: string;
  workspaceName?: string;
  sessionFile?: string;
  modelRef?: string;
  mentionRequired?: boolean;
  updatedAt: string;
}

export interface WorkspaceRecord {
  name: string;
  path: string;
  description?: string;
  // optional arbitrary metadata for extensions (e.g. workspace-agent)
  metadata?: Record<string, unknown>;
  updatedAt: string;
}

interface BotState {
  threads: Record<string, ThreadSessionRecord>;
  workspaces: Record<string, WorkspaceRecord>;
}

const DEFAULT_STATE: BotState = { threads: {}, workspaces: {} };

export class StateStore {
  constructor(private readonly filePath: string) {}

  async init(): Promise<void> {
    await fs.ensureFile(this.filePath);
    const raw = await fs.readFile(this.filePath, "utf8");
    if (!raw.trim()) {
      await this.write(DEFAULT_STATE);
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<BotState>;
      await this.write({
        threads: parsed.threads ?? {},
        workspaces: parsed.workspaces ?? {},
      });
    } catch {
      await this.write(DEFAULT_STATE);
    }
  }

  async getThread(threadId: string): Promise<ThreadSessionRecord | undefined> {
    const state = await this.read();
    return state.threads[threadId];
  }

  async upsertThread(record: ThreadSessionRecord): Promise<void> {
    const state = await this.read();
    state.threads[record.threadId] = record;
    await this.write(state);
  }

  async deleteThread(threadId: string): Promise<void> {
    const state = await this.read();
    delete state.threads[threadId];
    await this.write(state);
  }

  async listThreads(): Promise<ThreadSessionRecord[]> {
    const state = await this.read();
    return Object.values(state.threads).sort((a, b) => a.threadId.localeCompare(b.threadId));
  }

  async getWorkspace(name: string): Promise<WorkspaceRecord | undefined> {
    const state = await this.read();
    return state.workspaces[name];
  }

  async upsertWorkspace(record: WorkspaceRecord): Promise<void> {
    const state = await this.read();
    state.workspaces[record.name] = record;
    await this.write(state);
  }

  async deleteWorkspace(name: string): Promise<void> {
    const state = await this.read();
    delete state.workspaces[name];

    for (const thread of Object.values(state.threads)) {
      if (thread.workspaceName === name) {
        thread.workspaceName = undefined;
      }
    }

    await this.write(state);
  }

  async listWorkspaces(): Promise<WorkspaceRecord[]> {
    const state = await this.read();
    return Object.values(state.workspaces).sort((a, b) => a.name.localeCompare(b.name));
  }

  private async read(): Promise<BotState> {
    const raw = await fs.readFile(this.filePath, "utf8");
    if (!raw.trim()) return { ...DEFAULT_STATE };
    return JSON.parse(raw) as BotState;
  }

  private async write(state: BotState): Promise<void> {
    await fs.outputJson(this.filePath, state, { spaces: 2 });
  }
}
