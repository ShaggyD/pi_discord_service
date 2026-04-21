import React, { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdout, render, type Instance } from "ink";
import TextInput from "ink-text-input";
import { BusySessionError, RunawayAbortError, type PiSessionService } from "./pi-session.js";
import type { EventLog, ServiceLogEvent } from "./event-log.js";
import type { HeartbeatService } from "./heartbeat.js";
import type { WorkspaceRecord } from "./store.js";
import type { QueueMessage, SQLiteQueue } from "./sqlite-queue.js";
import { computeSpawnWorkspace, handleCtrlR, processEscDetach } from "./tui.handlers.js";

type ViewMode = "dashboard" | "session" | "logs" | "workspaces" | "inbox";

interface ServiceTuiProps {
  sessions: PiSessionService;
  eventLog: EventLog;
  heartbeat: HeartbeatService;
  queue: SQLiteQueue;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function fmtTime(ts?: string | number | Date): string {
  if (!ts) return "--:--:--";
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function fmtDur(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function shortenPath(p?: string): string {
  if (!p) return "-";
  const parts = p.split(/[/\\]/).filter(Boolean);
  if (parts.length <= 2) return p;
  return `.../${parts.slice(-2).join("/")}`;
}

type SessionStatusRow = { threadId: string; busy: boolean; model?: string; updatedAt: string; active?: boolean };

function App({ sessions, eventLog, heartbeat, queue }: ServiceTuiProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [tick, setTick] = useState(0);
  const [view, setView] = useState<ViewMode>("dashboard");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dashboardHighlight, setDashboardHighlight] = useState(0);
  const [statusMsg, setStatusMsg] = useState("Ready");

  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [logs, setLogs] = useState<ServiceLogEvent[]>([]);
  const [sessionsList, setSessionsList] = useState<SessionStatusRow[]>([]);
  const [inboxRows, setInboxRows] = useState<QueueMessage[]>([]);
  const [queueCounts, setQueueCounts] = useState<{ pending: number; processing: number; done: number; failed: number }>({
    pending: 0,
    processing: 0,
    done: 0,
    failed: 0,
  });
  const [sessionPrefill, setSessionPrefill] = useState<string | null>(null);

  const runRef = useRef<{ threadId?: string; status: "idle" | "running" | "done" | "error"; output?: string }>({ status: "idle" });
  const escDetachArmedUntilRef = useRef(0);

  // Fast UI tick (spinner/animations)
  useEffect(() => {
    const t = setInterval(() => {
      setTick((x) => x + 1);
    }, 100);
    return () => clearInterval(t);
  }, []);

  // Slower data refresh cadence
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      if (cancelled) return;
      setLogs(eventLog.getRecent(80));
      const known = await sessions.listKnownStatuses();
      setSessionsList(known);
      setInboxRows(queue.listMessages({ limit: 60 }));
      setQueueCounts(queue.getStatusCounts());
      try {
        const ws = await sessions.listWorkspaces();
        if (!cancelled) setWorkspaces(ws);
      } catch {
        // ignore transient refresh errors
      }
    };

    void refresh();
    const t = setInterval(() => {
      void refresh();
    }, 1000);

    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [eventLog, sessions, queue]);

  const health = heartbeat.getHealthSnapshot();
  const selectedSession = useMemo(() => sessionsList.find((s) => s.threadId === selectedId) ?? sessionsList[0], [sessionsList, selectedId]);

  const cycleView = () => {
    const views: ViewMode[] = ["dashboard", "session", "logs", "workspaces", "inbox"];
    const idx = views.indexOf(view);
    const next = views[(idx + 1) % views.length];
    setView(next);
    setStatusMsg(`${next.charAt(0).toUpperCase() + next.slice(1)}`);
  };

  useInput((input, key) => {
    if (key.ctrl && input === "c") {
      exit();
      process.kill(process.pid, "SIGINT");
      return;
    }

    if (view === "session" && key.escape && selectedSession) {
      const result = processEscDetach(Date.now(), escDetachArmedUntilRef.current, selectedSession.threadId);
      escDetachArmedUntilRef.current = result.newArmedUntil;
      setStatusMsg(result.statusMsg);
      if (result.detached) {
        setSelectedId(result.newSelectedId);
        setView("dashboard");
      }
      return;
    }

    // Ctrl+D end session
    if (key.ctrl && input === "d" && view === "session" && selectedSession) {
      const id = selectedSession.threadId;
      void sessions.endSession(id)
        .then(() => {
          setStatusMsg(`Session ${id} ended`);
          void sessions.listKnownStatuses().then((list) => {
            setSessionsList(list);
            // navigate away: pick next session or fall back to dashboard
            const next = list.find((s) => s.threadId !== id);
            if (next) {
              setSelectedId(next.threadId);
            } else {
              setView("dashboard");
            }
          }).catch(() => setView("dashboard"));
        })
        .catch((e) => setStatusMsg(`Error ending session: ${String(e)}`));
      return;
    }

    // Ctrl+M prefill model command in input
    if (key.ctrl && input === "m" && view === "session" && selectedSession) {
      setSessionPrefill(`/model `);
      setStatusMsg("Type model provider/id and press Enter to set model (e.g. openai/gpt-4)");
      return;
    }

    if (key.tab) { cycleView(); return; }
    
    // Global navigation
    if (key.ctrl && input === "h") { setView("dashboard"); setStatusMsg("Dashboard"); return; }
    if (key.ctrl && input === "j") { setView("session"); setStatusMsg("Session view"); return; }
    if (key.ctrl && input === "l") { setView("logs"); setStatusMsg("Logs view"); return; }
    if (key.ctrl && input === "w") { setView("workspaces"); setStatusMsg("Workspaces"); return; }
    if (key.ctrl && input === "i") { setView("inbox"); setStatusMsg("Inbox"); return; }
    if (key.ctrl && input === "r") {
      setStatusMsg(handleCtrlR(heartbeat));
      return;
    }
    
    // Dashboard navigation
    if (view === "dashboard") {
      if (key.upArrow) {
        setDashboardHighlight((i) => Math.max(0, i - 1));
        return;
      }
      if (key.downArrow) {
        setDashboardHighlight((i) => Math.min(sessionsList.length - 1, i + 1));
        return;
      }
      if (key.return && sessionsList[dashboardHighlight]) {
        setSelectedId(sessionsList[dashboardHighlight].threadId);
        setView("session");
        return;
      }
    }
    
    if (key.ctrl && input === "n") {
      setView("workspaces");
      setStatusMsg("Workspaces: create or spawn a session");
      return;
    }

    // Abort shortcut
    if (key.ctrl && input === "a" && selectedSession) {
      void sessions.abort(selectedSession.threadId);
      setStatusMsg(`Abort sent to ${selectedSession.threadId}`);
    }
  });

  const handleSendPrompt = async (threadId: string, text: string, onOutput: (text: string) => void) => {
    if (!text.trim()) return;
    runRef.current = { threadId, status: "running" };
    setStatusMsg("Running prompt...");

    try {
      const result = await sessions.runPromptByThreadId(
        threadId,
        text,
        {
          // Pi session callback already provides FULL assistant text so far.
          // Do not re-accumulate here, or output will duplicate/repeat.
          onTextDelta: async (fullText: string) => {
            onOutput(fullText);
          },
        },
        {},
      );

      // Ensure final text is reflected even if the last delta is missed.
      onOutput(result.text);
      runRef.current = { threadId, status: "done", output: result.text };
      setStatusMsg("Prompt complete");
    } catch (e) {
      let msg = e instanceof Error ? e.message : String(e);
      if (e instanceof BusySessionError) msg = "Session busy";
      if (e instanceof RunawayAbortError) msg = e.reason === "timeout" ? "Timeout" : "Max steps";
      runRef.current = { threadId, status: "error", output: msg };
      setStatusMsg(`Error: ${msg}`);
    }
  };

  const Tab = ({ label, active }: { label: string; active: boolean }) => (
    <Box paddingX={1}>
      <Text 
        color={active ? "cyan" : "gray"} 
        bold={active}
        underline={active}
      >
        {active ? `▸ ${label}` : `  ${label}`}
      </Text>
    </Box>
  );

  return (
    <Box flexDirection="column" height={stdout.rows || 40}>
      {/* Header */}
      <Box borderStyle="round" borderColor="cyan" paddingX={1}>
        <Box flexDirection="row" width="100%">
          <Box width="40%">
            <Text color="cyanBright" bold>PI Discord Service</Text>
          </Box>
          <Box width="60%" flexDirection="row" justifyContent="flex-end">
            <Tab label="Dashboard" active={view === "dashboard"} />
            <Tab label="Session" active={view === "session"} />
            <Tab label="Logs" active={view === "logs"} />
            <Tab label="Workspaces" active={view === "workspaces"} />
            <Tab label="Inbox" active={view === "inbox"} />
          </Box>
        </Box>
      </Box>

      {/* Status Bar */}
      <Box paddingX={1} flexDirection="row" width="100%">
        <Box width="50%">
          <Text color="green">● Heart Beat: {fmtTime(health.lastHeartbeatAt)}</Text>
          <Text>  </Text>
          <Text color="gray">next in {fmtDur(health.msUntilNextHeartbeat)}</Text>
        </Box>
        <Box width="50%" flexDirection="row" justifyContent="flex-end">
          <Text color="cyan">open:{health.openSessions}</Text>
          <Text>  </Text>
          <Text color="yellow">busy:{health.busySessions}</Text>
          <Text>  </Text>
          <Text color="magenta">queue:{health.queueDepth}</Text>
          <Text>  </Text>
          <Text color="red">failed:{queueCounts.failed}</Text>
        </Box>
      </Box>

      {/* Main Content */}
      <Box flexGrow={1} padding={1}>
        {view === "dashboard" && (
          <DashboardView 
            sessions={sessionsList} 
            highlighted={dashboardHighlight}
            onSelect={(id) => { setSelectedId(id); setView("session"); }} 
          />
        )}
        {view === "session" && selectedSession && (
          <SessionView
            session={selectedSession}
            sessions={sessions}
            eventLog={eventLog}
            onSend={handleSendPrompt}
            isRunning={runRef.current.threadId === selectedSession.threadId && runRef.current.status === "running"}
            tick={tick}
            prefillInput={sessionPrefill}
            onPrefillConsumed={() => setSessionPrefill(null)}
            onSetStatus={(s: string) => setStatusMsg(s)}
            healthSnapshot={health}
          />
        )}
        {view === "logs" && <LogsView logs={logs} />}
        {view === "workspaces" && <WorkspacesView sessions={sessions} workspaces={workspaces} onRefresh={() => void sessions.listWorkspaces().then(setWorkspaces)} />}
        {view === "inbox" && <InboxView rows={inboxRows} />}
        {!selectedSession && view === "session" && (
          <Box flexGrow={1} justifyContent="center" alignItems="center">
            <Text color="gray">No active sessions. Start one from Discord.</Text>
          </Box>
        )}
      </Box>

      {/* Footer */}
      <Box borderStyle="single" borderColor="gray" paddingX={1} flexDirection="row" justifyContent="space-between">
        <Text color="gray">{statusMsg}</Text>
        <Text color="gray">H:Dash J:Session L:Logs W:WS I:Inbox N:Spawn R:HB D:End M:Model /:Cmds EscEsc:Detach A:Abort C:Exit</Text>
      </Box>
    </Box>
  );
}

function DashboardView({ 
  sessions, 
  highlighted, 
  onSelect 
}: { 
  sessions: SessionStatusRow[];
  highlighted: number;
  onSelect: (id: string) => void;
}) {
  if (sessions.length === 0) {
    return (
      <Box flexGrow={1} borderStyle="round" borderColor="blue" padding={1} justifyContent="center" alignItems="center">
        <Text color="gray">No active sessions</Text>
      </Box>
    );
  }

  return (
    <Box flexGrow={1} borderStyle="round" borderColor="blue" padding={1} flexDirection="column">
      <Text bold color="blue">Active Sessions ({sessions.length})</Text>
      <Box flexGrow={1} flexDirection="column">
        {sessions.map((s, i) => (
          <Box key={s.threadId} paddingY={0}>
            <Text color={i === highlighted ? "cyan" : "white"} bold={i === highlighted}>
              {i === highlighted ? "> " : "  "}{s.threadId} | {s.active === false ? "cold" : s.busy ? "BUSY" : "idle"} | {s.model ?? "default"}
            </Text>
          </Box>
        ))}
      </Box>
      <Text color="gray">↑↓ to select, Enter to open</Text>
    </Box>
  );
}

type ConversationMsg = { role: "user" | "ai"; text: string };

type SessionViewState = {
  input: string;
  conversation: ConversationMsg[];
  binding: { workspaceName?: string; workspaceCwd?: string };
  sessionLogs: ServiceLogEvent[];
  activeRunId: number;
  runStatus: "idle" | "running" | "done" | "error";
  streamingText: string;
};

type SessionViewAction =
  | { type: "input/changed"; value: string }
  | { type: "binding/loaded"; binding: { workspaceName?: string; workspaceCwd?: string } }
  | { type: "logs/updated"; logs: ServiceLogEvent[] }
  | { type: "run/submitted"; runId: number; prompt: string }
  | { type: "run/delta"; runId: number; text: string }
  | { type: "run/completed"; runId: number }
  | { type: "run/failed"; runId: number };

const initialSessionViewState: SessionViewState = {
  input: "",
  conversation: [],
  binding: {},
  sessionLogs: [],
  activeRunId: 0,
  runStatus: "idle",
  streamingText: "",
};

function sessionViewReducer(state: SessionViewState, action: SessionViewAction): SessionViewState {
  switch (action.type) {
    case "input/changed":
      return { ...state, input: action.value };
    case "binding/loaded":
      return { ...state, binding: action.binding };
    case "logs/updated":
      return { ...state, sessionLogs: action.logs };
    case "run/submitted":
      return {
        ...state,
        input: "",
        activeRunId: action.runId,
        runStatus: "running",
        streamingText: "",
        conversation: [...state.conversation, { role: "user", text: action.prompt }],
      };
    case "run/delta":
      if (action.runId !== state.activeRunId) return state;
      return { ...state, streamingText: action.text };
    case "run/completed":
      if (action.runId !== state.activeRunId) return state;
      return state.streamingText
        ? {
            ...state,
            runStatus: "done",
            conversation: [...state.conversation, { role: "ai", text: state.streamingText }],
            streamingText: "",
          }
        : { ...state, runStatus: "done" };
    case "run/failed":
      if (action.runId !== state.activeRunId) return state;
      return { ...state, runStatus: "error", streamingText: "" };
    default:
      return state;
  }
}

function SessionView({
  session,
  sessions,
  eventLog,
  onSend,
  isRunning,
  tick,
  prefillInput,
  onPrefillConsumed,
  onSetStatus,
  healthSnapshot,
}: {
  session: SessionStatusRow;
  sessions: PiSessionService;
  eventLog: EventLog;
  onSend: (id: string, text: string, onOutput: (text: string) => void) => void;
  isRunning: boolean;
  tick: number;
  prefillInput?: string | null;
  onPrefillConsumed?: () => void;
  onSetStatus?: (s: string) => void;
  healthSnapshot?: { openSessions: number; busySessions: number; queueDepth: number; lastHeartbeatAt?: string };
}) {
  const [state, dispatch] = useReducer(sessionViewReducer, initialSessionViewState);
  const status = sessions.getStatus(session.threadId);

  useEffect(() => {
    void sessions
      .getWorkspaceBinding(session.threadId)
      .then((binding) => dispatch({ type: "binding/loaded", binding }));
  }, [session.threadId, sessions]);

  useEffect(() => {
    if (prefillInput && prefillInput.length > 0) {
      dispatch({ type: "input/changed", value: prefillInput });
      // consume immediately by resetting — do NOT put onPrefillConsumed in deps
      void onPrefillConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillInput]);

  useEffect(() => {
    const updateLogs = () => {
      dispatch({
        type: "logs/updated",
        logs: eventLog.getRecent(20).filter((l) => l.threadId === session.threadId),
      });
    };
    updateLogs();
    const t = setInterval(updateLogs, 500);
    return () => clearInterval(t);
  }, [session.threadId, eventLog]);

  const submit = async () => {
    const raw = state.input.trim();
    if (!raw) return;

    // Slash-like commands support in TUI session input
    if (raw.startsWith("/")) {
      const parts = raw.slice(1).split(/\s+/);
      const cmd = parts[0];
      const arg = parts.slice(1).join(" ");

      try {
        if (cmd === "model") {
          if (!arg) {
            onSetStatus?.("Usage: /model provider/model-id");
          } else {
            await sessions.setModel({ threadId: session.threadId, guildId: session.threadId, channelId: session.threadId }, arg);
            onSetStatus?.(`Model set to ${arg}`);
          }
        } else if (cmd === "abort") {
          await sessions.abort(session.threadId);
          onSetStatus?.("Abort sent");
        } else if (cmd === "new") {
          await sessions.newSession({ threadId: session.threadId, guildId: session.threadId, channelId: session.threadId });
          onSetStatus?.("Started new session");
        } else if (cmd === "status") {
          const st = sessions.getStatus(session.threadId);
          onSetStatus?.(`active=${st.active} busy=${st.busy} model=${st.model ?? "(default)"} context=${st.contextPercent?.toFixed(0) ?? "?"}%`);
        } else if (cmd === "bind") {
          if (!arg) {
            onSetStatus?.("Usage: /bind <workspace-name>");
          } else {
            await sessions.bindWorkspaceByThreadId(session.threadId, arg);
            onSetStatus?.(`Bound workspace: ${arg}`);
          }
        } else if (cmd === "unbind") {
          await sessions.unbindWorkspaceByThreadId(session.threadId);
          onSetStatus?.("Workspace unbound");
        } else if (cmd === "whoami") {
          onSetStatus?.(`session=${session.threadId.slice(0, 12)}… ws=${state.binding.workspaceName ?? "(default)"}`);
        } else if (cmd === "health") {
          const h = healthSnapshot;
          onSetStatus?.(h
            ? `open=${h.openSessions} busy=${h.busySessions} queue=${h.queueDepth} hb=${h.lastHeartbeatAt ? new Date(h.lastHeartbeatAt).toLocaleTimeString() : "none"}`
            : "health: no snapshot");
        } else if (cmd === "help") {
          onSetStatus?.("Commands: /model /abort /new /status /bind /unbind /whoami /health /help");
        } else {
          onSetStatus?.(`Unknown command: ${cmd}`);
        }
      } catch (e) {
        onSetStatus?.(`Command error: ${String(e)}`);
      }

      dispatch({ type: "input/changed", value: "" });
      return;
    }

    const prompt = raw;
    const runId = state.activeRunId + 1;
    dispatch({ type: "run/submitted", runId, prompt });

    try {
      await onSend(session.threadId, prompt, (text) => {
        dispatch({ type: "run/delta", runId, text });
      });
    } catch {
      // onSend handles its own errors; fallthrough
    }
  };

  useEffect(() => {
    if (!isRunning) {
      if (state.runStatus === "running") {
        dispatch({ type: "run/completed", runId: state.activeRunId });
      }
    }
  }, [isRunning, state.runStatus, state.activeRunId]);

  useEffect(() => {
    if (!isRunning && state.runStatus === "running" && !state.streamingText) {
      dispatch({ type: "run/failed", runId: state.activeRunId });
    }
  }, [isRunning, state.runStatus, state.streamingText, state.activeRunId]);

  const spinner = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
  const shortPath = shortenPath(state.binding.workspaceCwd);

  return (
    <Box flexGrow={1} flexDirection="row" gap={1}>
      <Box flexGrow={1} borderStyle="round" borderColor="green" padding={1} flexDirection="column">
        <Text bold color="green">Conversation</Text>
        <Box flexGrow={1} flexDirection="column" overflow="hidden">
          {state.conversation.slice(-30).map((msg, i) => (
            <Box key={i} flexDirection="column" marginY={0}>
              <Text color={msg.role === "user" ? "cyan" : "green"} bold>
                {msg.role === "user" ? "You:" : "Pi:"}
              </Text>
              <Text wrap="wrap">{msg.text}</Text>
            </Box>
          ))}
          {isRunning && (
            <Box flexDirection="column" marginY={0}>
              <Text color="green" bold>Pi:</Text>
              <Text color="cyan">{spinner} {state.streamingText || "Thinking..."}</Text>
            </Box>
          )}
        </Box>
        <Box marginTop={1}>
          <SlashCommandInput
            value={state.input}
            onChange={(value) => dispatch({ type: "input/changed", value })}
            onSubmit={submit}
            placeholder="Type prompt or / for commands..."
          />
        </Box>
      </Box>

      <Box width={38} borderStyle="round" borderColor="yellow" padding={1} flexDirection="column">
        <Text bold color="yellow">Session Activity</Text>
        <Box flexDirection="column" marginTop={1}>
          <KeyValue label="ID" value={session.threadId.slice(0, 10) + "..."} />
          <KeyValue label="Busy" value={status.busy ? "Yes" : "No"} valueColor={status.busy ? "yellow" : undefined} />
          <KeyValue label="Model" value={status.model ?? "(default)"} />
          <KeyValue label="Thinking" value={status.thinkingLevel ?? "unknown"} />
          <KeyValue label="Context" value={status.contextPercent == null ? "unknown" : `${status.contextPercent.toFixed(1)}%`} />
          <KeyValue label="Workspace" value={state.binding.workspaceName ?? "(default)"} />
          <KeyValue label="Path" value={shortPath} />
          <KeyValue label="Status" value={isRunning ? `${spinner} processing` : "idle"} valueColor={isRunning ? "cyan" : undefined} />
        </Box>

        <Box marginTop={1}>
          <Text bold color="yellow">Recent Logs</Text>
        </Box>
        <Box flexGrow={1} flexDirection="column" overflow="hidden">
          {state.sessionLogs.length === 0 ? (
            <Text color="gray">No recent logs</Text>
          ) : (
            state.sessionLogs.slice(-10).map((l, i) => (
              <Text key={i} color={l.level === "error" ? "red" : l.level === "warn" ? "yellow" : "gray"} wrap="truncate">
                {fmtTime(l.timestamp)} {l.message.slice(0, 30)}
              </Text>
            ))
          )}
        </Box>
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Slash-command registry + autocomplete input component
// ---------------------------------------------------------------------------

type SlashCommand = {
  name: string;
  description: string;
  syntax: string;
  example?: string;
};

const SLASH_COMMANDS: SlashCommand[] = [
  { name: "model", description: "Change conversation model", syntax: "/model <provider/model-id>", example: "openai/gpt-4" },
  { name: "abort", description: "Abort the current running prompt", syntax: "/abort" },
  { name: "new", description: "Start a fresh session", syntax: "/new" },
  { name: "status", description: "Show session status", syntax: "/status" },
  { name: "bind", description: "Bind workspace to session", syntax: "/bind <workspace-name>" },
  { name: "unbind", description: "Unbind workspace from session", syntax: "/unbind" },
  { name: "whoami", description: "Show operator identity", syntax: "/whoami" },
  { name: "health", description: "Show service health", syntax: "/health" },
  { name: "help", description: "Show available commands", syntax: "/help" },
];

function getSuggestions(input: string): SlashCommand[] {
  if (!input.startsWith("/")) return [];
  const query = input.slice(1).toLowerCase();
  if (!query) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter(
    (c) =>
      c.name.startsWith(query) ||
      c.name.includes(query) ||
      c.description.toLowerCase().includes(query),
  );
}

function SlashCommandInput({
  value,
  onChange,
  onSubmit,
  placeholder = ">",
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  placeholder?: string;
}) {
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const suggestions = getSuggestions(value);

  // Reset selection when suggestion list changes
  useEffect(() => {
    setSuggestionIndex(0);
  }, [value]);

  useInput((input, key) => {
    if (key.tab && suggestions.length > 0) {
      // Autocomplete with top (or current) suggestion
      const cmd = suggestions[suggestionIndex % suggestions.length];
      // Build the completed string: "/cmd " with a trailing space
      const completed = `/${cmd.name} `;
      onChange(completed);
      return;
    }

    if (key.return) {
      onSubmit(value);
      return;
    }

    // Regular character input — append to value
    if (input && !key.ctrl && !key.meta && input.length === 1) {
      onChange(value + input);
    }

    // Arrow-up / arrow-down cycle through suggestions
    if (key.upArrow && suggestions.length > 0) {
      setSuggestionIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
    }
    if (key.downArrow && suggestions.length > 0) {
      setSuggestionIndex((i) => (i + 1) % suggestions.length);
    }

    // Backspace
    if (key.backspace) {
      onChange(value.slice(0, -1));
    }

    // Escape — dismiss suggestions
    if (key.escape && suggestions.length > 0) {
      // just leave them; they auto-hide when input no longer starts with /
    }
  });

  return (
    <Box flexDirection="column">
      {/* Input row */}
      <Box borderStyle="single" borderColor="cyan" paddingX={1} paddingY={0}>
        {value.length > 0 && <Text color="cyan">{value}</Text>}
        <Text color="cyan">▎</Text>
        {value.length === 0 && <Text color="gray">{placeholder}</Text>}
      </Box>

      {/* Suggestion dropdown */}
      {suggestions.length > 0 && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
          paddingY={0}
          marginTop={1}
        >
          {suggestions.map((cmd, i) => (
            <Box key={cmd.name} flexDirection="row">
              <Text color={i === suggestionIndex ? "cyan" : "gray"} bold={i === suggestionIndex}>
                {i === suggestionIndex ? "▸ " : "  "}
              </Text>
              <Text color={i === suggestionIndex ? "white" : "gray"} bold={i === suggestionIndex}>
                {cmd.syntax}
              </Text>
              <Text color="gray">  — {cmd.description}</Text>
            </Box>
          ))}
          {suggestions.length > 1 && (
            <Text color="gray">Tab: autocomplete  ↑↓: navigate  Enter: run</Text>
          )}
        </Box>
      )}
    </Box>
  );
}

function KeyValue({ label, value, valueColor, dim }: { label: string; value: string; valueColor?: string; dim?: boolean }) {
  return (
    <Box flexDirection="row" justifyContent="space-between" paddingY={0}>
      <Text color="gray">{label}:</Text>
      <Text color={valueColor || (dim ? "gray" : "white")} bold={!dim}>{value}</Text>
    </Box>
  );
}

function LogsView({ logs }: { logs: ServiceLogEvent[] }) {
  const [filter, setFilter] = useState("");
  const filtered = logs.filter(l => 
    !filter || l.message.toLowerCase().includes(filter.toLowerCase()) || 
    l.level.toLowerCase().includes(filter.toLowerCase())
  );
  
  return (
    <Box flexGrow={1} borderStyle="round" borderColor="magenta" padding={1} flexDirection="column">
      <Text bold color="magenta">System Logs ({filtered.length})</Text>
      <Box borderStyle="single" borderColor="gray" paddingX={1} marginBottom={1}>
        <TextInput value={filter} onChange={setFilter} placeholder="Filter logs..." />
      </Box>
      <Box flexGrow={1} flexDirection="column" overflow="hidden">
        {filtered.length === 0 ? (
          <Text color="gray">No logs to display</Text>
        ) : (
          filtered.slice(-40).map((l, i) => (
            <Text key={i} color={l.level === "error" ? "red" : l.level === "warn" ? "yellow" : "white"} wrap="truncate">
              {fmtTime(l.timestamp)} [{l.level.toUpperCase()}] {l.threadId ? `[${l.threadId}] ` : ""}{l.message}
            </Text>
          ))
        )}
      </Box>
    </Box>
  );
}

function InboxView({ rows }: { rows: QueueMessage[] }) {
  const [filter, setFilter] = useState("");
  const filtered = rows.filter((r) => {
    const hay = `${r.id} ${r.status} ${r.from_workspace} ${r.to_workspace} ${r.message_type} ${r.error ?? ""}`.toLowerCase();
    return hay.includes(filter.toLowerCase());
  });

  return (
    <Box flexGrow={1} borderStyle="round" borderColor="magenta" padding={1} flexDirection="column">
      <Text bold color="magenta">Queue Inbox ({rows.length})</Text>
      <TextInput value={filter} onChange={setFilter} placeholder="Filter inbox..." />
      <Box marginTop={1} flexDirection="column">
        {filtered.length === 0 ? (
          <Text color="gray">No queue messages</Text>
        ) : (
          filtered.slice(0, 50).map((m) => (
            <Text key={m.id} color={m.status === "failed" ? "red" : m.status === "processing" ? "yellow" : "white"} wrap="truncate">
              #{m.id} [{m.status}] {m.from_workspace} → {m.to_workspace} attempts={m.attempts} {m.error ? `error=${m.error}` : m.message_type}
            </Text>
          ))
        )}
      </Box>
    </Box>
  );
}

function WorkspacesView({ sessions, workspaces, onRefresh }: { sessions: PiSessionService; workspaces: WorkspaceRecord[]; onRefresh: () => void }) {
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [desc, setDesc] = useState("");
  const [spawnThreadId, setSpawnThreadId] = useState("");
  const [spawnWorkspace, setSpawnWorkspace] = useState("");
  const [status, setStatus] = useState("");
  const [activePane, setActivePane] = useState<"list" | "create" | "spawn">("list");
  const [createField, setCreateField] = useState<"name" | "path" | "desc">("name");
  const [spawnField, setSpawnField] = useState<"thread" | "workspace">("thread");
  const [selectedWorkspaceIdx, setSelectedWorkspaceIdx] = useState(0);

  useEffect(() => {
    if (workspaces.length === 0) {
      setSelectedWorkspaceIdx(0);
      return;
    }
    setSelectedWorkspaceIdx((idx) => Math.max(0, Math.min(workspaces.length - 1, idx)));
  }, [workspaces.length]);

  const selectedWorkspace = workspaces[selectedWorkspaceIdx];

  useInput((input, key) => {
    if (key.ctrl && key.rightArrow) {
      setActivePane((p) => (p === "list" ? "create" : p === "create" ? "spawn" : "list"));
      return;
    }
    if (key.ctrl && key.leftArrow) {
      setActivePane((p) => (p === "spawn" ? "create" : p === "create" ? "list" : "spawn"));
      return;
    }

    if (activePane === "list") {
      if (key.downArrow && workspaces.length > 0) {
        setSelectedWorkspaceIdx((i) => Math.min(workspaces.length - 1, i + 1));
        return;
      }
      if (key.upArrow && workspaces.length > 0) {
        setSelectedWorkspaceIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (key.return && selectedWorkspace) {
        setSpawnWorkspace("");
        setActivePane("spawn");
        setSpawnField("thread");
        setStatus(`Selected workspace ${selectedWorkspace.name} for spawn`);
      }
      return;
    }

    if (activePane === "create") {
      const fields: Array<typeof createField> = ["name", "path", "desc"];
      const idx = fields.indexOf(createField);
      if (key.tab || key.downArrow) setCreateField(fields[(idx + 1) % fields.length]!);
      if (key.upArrow) setCreateField(fields[(idx - 1 + fields.length) % fields.length]!);
      return;
    }

    if (activePane === "spawn") {
      const fields: Array<typeof spawnField> = ["thread", "workspace"];
      const idx = fields.indexOf(spawnField);
      if (key.tab || key.downArrow) setSpawnField(fields[(idx + 1) % fields.length]!);
      if (key.upArrow) setSpawnField(fields[(idx - 1 + fields.length) % fields.length]!);
      if (input === "-") {
        setSpawnWorkspace("-");
      }
    }
  });

  const create = async () => {
    try {
      await sessions.createWorkspace(name, path, desc || undefined);
      setStatus(`Created ${name}`);
      setName(""); setPath(""); setDesc("");
      onRefresh();
    } catch (e) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const spawnSession = async () => {
    const threadId = spawnThreadId.trim() || `tui-${Date.now().toString(36)}`;
    const workspace = computeSpawnWorkspace(spawnWorkspace, selectedWorkspace?.name);
    const identity = {
      threadId,
      guildId: "tui",
      channelId: threadId,
    };

    try {
      await sessions.newSession(identity);
      if (workspace) {
        await sessions.bindWorkspace(identity, workspace);
      }
      setStatus(`Spawned session ${threadId}${workspace ? ` bound to ${workspace}` : ""}`);
      setSpawnThreadId("");
      setSpawnWorkspace("");
      onRefresh();
    } catch (e) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <Box flexGrow={1} borderStyle="round" borderColor="cyan" padding={1} flexDirection="row" gap={2}>
      <Box flexGrow={1} flexDirection="column" borderStyle="single" borderColor={activePane === "list" ? "cyan" : "gray"} padding={1}>
        <Text bold color="cyan">Workspaces</Text>
        {workspaces.length === 0 ? (
          <Text color="gray">No workspaces yet</Text>
        ) : workspaces.map((w, i) => (
          <Box key={w.name} flexDirection="row" justifyContent="space-between" paddingY={0}>
            <Text color={i === selectedWorkspaceIdx ? "cyan" : "white"}>
              {i === selectedWorkspaceIdx ? "> " : "  "}{w.name} → {shortenPath(w.path)}
            </Text>
            <Text color="red">{i === selectedWorkspaceIdx ? "[selected]" : ""}</Text>
          </Box>
        ))}
        <Box marginTop={1}>
          <Text color="gray">List: ↑/↓ select · Enter use for spawn · Ctrl+→ next pane</Text>
        </Box>
        <Text color="gray">{status}</Text>
      </Box>

      <Box flexGrow={1} flexDirection="column" gap={1}>
        <Box borderStyle="single" borderColor={activePane === "create" ? "cyan" : "gray"} padding={1} flexDirection="column">
          <Text bold>Create Workspace</Text>
          <TextInput
            value={name}
            onChange={setName}
            onSubmit={create}
            placeholder="name"
            focus={activePane === "create" && createField === "name"}
          />
          <Box marginY={1} />
          <TextInput
            value={path}
            onChange={setPath}
            onSubmit={create}
            placeholder="/absolute/or/relative/path"
            focus={activePane === "create" && createField === "path"}
          />
          <Box marginY={1} />
          <TextInput
            value={desc}
            onChange={setDesc}
            onSubmit={create}
            placeholder="description (optional)"
            focus={activePane === "create" && createField === "desc"}
          />
        </Box>

        <Box borderStyle="single" borderColor={activePane === "spawn" ? "cyan" : "gray"} padding={1} flexDirection="column">
          <Text bold>Spawn Session</Text>
          <Text color="gray">Selected workspace: {selectedWorkspace?.name ?? "(none)"}</Text>
          <TextInput
            value={spawnThreadId}
            onChange={setSpawnThreadId}
            onSubmit={spawnSession}
            placeholder="thread id (blank = auto)"
            focus={activePane === "spawn" && spawnField === "thread"}
          />
          <Box marginY={1} />
          <TextInput
            value={spawnWorkspace}
            onChange={setSpawnWorkspace}
            onSubmit={spawnSession}
            placeholder="workspace override (blank=selected, -=none)"
            focus={activePane === "spawn" && spawnField === "workspace"}
          />
          <Box marginTop={1}>
            <Text color="cyan">Ctrl+←/→ switch pane · Enter submits active pane</Text>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}

export class ServiceTui {
  private instance: Instance | undefined;

  constructor(
    private readonly sessions: PiSessionService,
    private readonly eventLog: EventLog,
    private readonly heartbeat: HeartbeatService,
    private readonly queue: SQLiteQueue,
  ) {}

  start(): void {
    this.instance = render(<App sessions={this.sessions} eventLog={this.eventLog} heartbeat={this.heartbeat} queue={this.queue} />);
  }

  stop(): void {
    this.instance?.unmount();
    this.instance = undefined;
  }
}
