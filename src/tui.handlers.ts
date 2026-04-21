export function processEscDetach(
  now: number,
  escArmedUntil: number,
  selectedSessionId: string | null,
  windowMs = 700,
): {
  detached: boolean;
  newArmedUntil: number;
  newSelectedId: string | null;
  statusMsg: string;
} {
  if (!selectedSessionId) {
    return {
      detached: false,
      newArmedUntil: escArmedUntil,
      newSelectedId: null,
      statusMsg: "No active session",
    };
  }

  if (now <= escArmedUntil) {
    return {
      detached: true,
      newArmedUntil: 0,
      newSelectedId: null,
      statusMsg: `Detached from ${selectedSessionId}`,
    };
  }

  return {
    detached: false,
    newArmedUntil: now + windowMs,
    newSelectedId: selectedSessionId,
    statusMsg: "Press Esc again to detach session",
  };
}

export function handleCtrlR(heartbeat: { triggerNow: () => void }): string {
  heartbeat.triggerNow();
  return "Manual heartbeat sent";
}

export function computeSpawnWorkspace(rawWorkspace: string, selectedWorkspaceName?: string): string {
  const raw = rawWorkspace.trim().toLowerCase();
  if (raw === "-") return "";
  if (raw) return raw;
  return selectedWorkspaceName ?? "";
}
