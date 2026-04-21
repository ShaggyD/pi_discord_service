export type ScheduleEntry = {
  id: string; // unique id
  name: string;
  cron?: string; // optional cron expression
  runAt?: number; // optional epoch ms for one-off
  payload?: any; // arbitrary payload for job
  createdAt: number;
};

// In-memory store for schedules. Replace with durable store / queue wiring.
const SCHEDULES = new Map<string, ScheduleEntry>();

export function createSchedule(entry: Omit<ScheduleEntry, "id" | "createdAt"> & { id?: string }): ScheduleEntry {
  const id = entry.id ?? `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const now = Date.now();
  const s: ScheduleEntry = { ...entry, id, createdAt: now } as ScheduleEntry;
  SCHEDULES.set(id, s);

  // TODO: Wire this into the queue/worker system so scheduled jobs are enqueued and executed.
  // e.g. push to sqlite-queue or other job scheduler; start timers for in-process scheduling.

  return s;
}

export function listSchedules(): ScheduleEntry[] {
  return Array.from(SCHEDULES.values()).sort((a, b) => a.createdAt - b.createdAt);
}

export function getSchedule(id: string): ScheduleEntry | undefined {
  return SCHEDULES.get(id);
}

export function deleteSchedule(id: string): boolean {
  const existed = SCHEDULES.delete(id);

  // TODO: Remove any queued/pending jobs for this schedule from the queue system.

  return existed;
}

export async function runScheduleNow(id: string): Promise<{ success: boolean; message?: string }> {
  const s = SCHEDULES.get(id);
  if (!s) return { success: false, message: "not_found" };

  // TODO: Enqueue job into the real queue for immediate execution. For now, simulate async execution.
  try {
    // Placeholder: simulate work
    await Promise.resolve();
    return { success: true };
  } catch (err: any) {
    return { success: false, message: err?.message ?? String(err) };
  }
}

export default {
  createSchedule,
  listSchedules,
  getSchedule,
  deleteSchedule,
  runScheduleNow,
};
