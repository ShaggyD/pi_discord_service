import { StateStore, WorkspaceRecord } from "../store.js";
import { Workspace, WorkspaceAgent, WorkspaceMetadata } from "./types.js";

export class InMemoryWorkspaceRegistry implements WorkspaceAgent {
  private cache: Map<string, Workspace> = new Map();

  constructor(private readonly store: StateStore) {}

  private toDomain(record: WorkspaceRecord): Workspace {
    return {
      name: record.name,
      path: record.path,
      description: record.description,
      metadata: (record.metadata as WorkspaceMetadata) ?? undefined,
      updatedAt: record.updatedAt,
    };
  }

  private toRecord(ws: Workspace): WorkspaceRecord {
    return {
      name: ws.name,
      path: ws.path,
      description: ws.description,
      metadata: ws.metadata,
      updatedAt: ws.updatedAt,
    };
  }

  async getWorkspace(name: string): Promise<Workspace | undefined> {
    // prefer cache
    const cached = this.cache.get(name);
    if (cached) return cached;
    const rec = await this.store.getWorkspace(name);
    if (!rec) return undefined;
    const domain = this.toDomain(rec);
    this.cache.set(name, domain);
    return domain;
  }

  async listWorkspaces(): Promise<Workspace[]> {
    const recs = await this.store.listWorkspaces();
    const domains = recs.map((r: WorkspaceRecord) => this.toDomain(r));
    // refresh cache
    this.cache = new Map(domains.map((d: Workspace) => [d.name, d]));
    return domains;
  }

  async createWorkspace(ws: Pick<Workspace, "name" | "path" | "description">): Promise<Workspace> {
    const now = new Date().toISOString();
    const domain: Workspace = {
      name: ws.name,
      path: ws.path,
      description: ws.description,
      metadata: {},
      updatedAt: now,
    };
    await this.store.upsertWorkspace(this.toRecord(domain));
    this.cache.set(domain.name, domain);
    return domain;
  }

  async updateWorkspace(ws: Workspace): Promise<Workspace> {
    const now = new Date().toISOString();
    const updated: Workspace = { ...ws, updatedAt: now };
    await this.store.upsertWorkspace(this.toRecord(updated));
    this.cache.set(updated.name, updated);
    return updated;
  }

  async deleteWorkspace(name: string): Promise<void> {
    await this.store.deleteWorkspace(name);
    this.cache.delete(name);
  }

  async setMetadata(name: string, metadata: WorkspaceMetadata): Promise<void> {
    const rec = await this.store.getWorkspace(name);
    if (!rec) throw new Error(`workspace not found: ${name}`);
    rec.metadata = { ...(rec.metadata ?? {}), ...metadata };
    rec.updatedAt = new Date().toISOString();
    await this.store.upsertWorkspace(rec);
    this.cache.delete(name);
  }

  async getMetadata(name: string): Promise<WorkspaceMetadata | undefined> {
    const rec = await this.store.getWorkspace(name);
    return rec?.metadata as WorkspaceMetadata | undefined;
  }
}
