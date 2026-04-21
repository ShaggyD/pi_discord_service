export interface WorkspaceMetadata {
  // arbitrary key/value metadata about the workspace
  [key: string]: unknown;
}

export interface Workspace {
  name: string;
  path: string;
  description?: string;
  metadata?: WorkspaceMetadata;
  updatedAt: string; // ISO timestamp
}

export interface WorkspaceAgent {
  getWorkspace(name: string): Promise<Workspace | undefined>;
  listWorkspaces(): Promise<Workspace[]>;
  createWorkspace(ws: Pick<Workspace, "name" | "path" | "description">): Promise<Workspace>;
  updateWorkspace(ws: Workspace): Promise<Workspace>;
  deleteWorkspace(name: string): Promise<void>;
  setMetadata(name: string, metadata: WorkspaceMetadata): Promise<void>;
  getMetadata(name: string): Promise<WorkspaceMetadata | undefined>;
}
