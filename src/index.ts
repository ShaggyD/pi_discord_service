import fs from "fs-extra";
import path from "node:path";
import { appConfig } from "./config.js";
import { DiscordBot } from "./discord-bot.js";
import { EventLog } from "./event-log.js";
import { HeartbeatService } from "./heartbeat.js";
import { PiSessionService } from "./pi-session.js";
import { SQLiteQueue } from "./sqlite-queue.js";
import { StateStore } from "./store.js";
import { ServiceTui } from "./tui.js";
import { QueueWorker } from "./queue-worker.js";

async function main(): Promise<void> {
  await fs.ensureDir(appConfig.workspacesDir);
  await fs.ensureDir(path.dirname(appConfig.stateFile));
  await fs.ensureDir(path.dirname(appConfig.queueDbFile));

  const stateStore = new StateStore(appConfig.stateFile);
  await stateStore.init();

  const eventLog = new EventLog();
  const sessions = new PiSessionService(appConfig, stateStore, eventLog);
  const queue = new SQLiteQueue(appConfig.queueDbFile);
  const heartbeat = new HeartbeatService(appConfig.heartbeatIntervalMs, sessions, queue, eventLog);
  const bot = new DiscordBot(appConfig, sessions, eventLog, heartbeat, queue);
  const worker = new QueueWorker(queue, sessions, eventLog, 1500, 5, 5, {
    onWorkspacePromptResult: (event) => bot.postWorkspaceAgentResponse(event),
  });
  const tui = new ServiceTui(sessions, eventLog, heartbeat, queue);

  heartbeat.start();
  worker.start();

  if (process.stdin.isTTY) {
    tui.start();
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    worker.stop();
    heartbeat.stop();
    tui.stop();
    await bot.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => { void shutdown(); });
  process.on("SIGTERM", () => { void shutdown(); });

  await bot.start();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
