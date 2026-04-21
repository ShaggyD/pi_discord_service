type Level = "info" | "warn" | "error";

export interface ServiceLogEvent {
  timestamp: string;
  level: Level;
  message: string;
  threadId?: string;
}

type Listener = (event: ServiceLogEvent) => void;

export class EventLog {
  private readonly listeners = new Set<Listener>();
  private readonly events: ServiceLogEvent[] = [];

  constructor(private readonly maxEntries = 500) {}

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getRecent(limit = 100): ServiceLogEvent[] {
    return this.events.slice(-limit);
  }

  info(message: string, threadId?: string): void {
    this.push({ timestamp: new Date().toISOString(), level: "info", message, threadId });
  }

  warn(message: string, threadId?: string): void {
    this.push({ timestamp: new Date().toISOString(), level: "warn", message, threadId });
  }

  error(message: string, threadId?: string): void {
    this.push({ timestamp: new Date().toISOString(), level: "error", message, threadId });
  }

  private push(event: ServiceLogEvent): void {
    this.events.push(event);
    if (this.events.length > this.maxEntries) {
      this.events.shift();
    }
    for (const listener of this.listeners) listener(event);
  }
}
