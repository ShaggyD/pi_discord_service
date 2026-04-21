import path from "node:path";
import { config as loadEnv } from "dotenv";
import { z } from "zod";

loadEnv({
  path: path.resolve(process.cwd(), ".env"),
  override: true,
});

const optionalNonEmptyString = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed.length === 0 ? undefined : trimmed;
  },
  z.string().min(1).optional(),
);

const EnvSchema = z
  .object({
    DISCORD_TOKEN: z.string().min(1),
    DISCORD_CLIENT_ID: z.string().min(1),
    DISCORD_GUILD_ID: optionalNonEmptyString,
    PI_DEFAULT_MODEL_PROVIDER: optionalNonEmptyString,
    PI_DEFAULT_MODEL_ID: optionalNonEmptyString,
    PI_RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
    PI_MAX_STEPS: z.coerce.number().int().positive().default(12),
    PI_STATE_FILE: z.string().min(1).default(".data/state.json"),
    PI_WORKSPACES_DIR: z.string().min(1).default(".data/workspaces"),
    PI_MESSAGE_EDIT_INTERVAL_MS: z.coerce.number().int().positive().default(800),
    PI_REGISTER_COMMANDS_ON_BOOT: z
      .string()
      .default("true")
      .transform((v) => v.toLowerCase() === "true"),
    PI_QUEUE_DB_FILE: z.string().min(1).default(".data/pi-service.db"),
    PI_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  })
  .refine(
    (value) => {
      const providerSet = Boolean(value.PI_DEFAULT_MODEL_PROVIDER);
      const modelSet = Boolean(value.PI_DEFAULT_MODEL_ID);
      return providerSet === modelSet;
    },
    {
      message: "PI_DEFAULT_MODEL_PROVIDER and PI_DEFAULT_MODEL_ID must both be set or both be empty",
      path: ["PI_DEFAULT_MODEL_PROVIDER"],
    },
  );

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error(parsed.error.flatten().fieldErrors);
  throw new Error("Invalid environment configuration");
}

const env = parsed.data;

export const appConfig = {
  discordToken: env.DISCORD_TOKEN,
  discordClientId: env.DISCORD_CLIENT_ID,
  discordGuildId: env.DISCORD_GUILD_ID,
  defaultModelProvider: env.PI_DEFAULT_MODEL_PROVIDER,
  defaultModelId: env.PI_DEFAULT_MODEL_ID,
  runTimeoutMs: env.PI_RUN_TIMEOUT_MS,
  maxSteps: env.PI_MAX_STEPS,
  stateFile: path.resolve(env.PI_STATE_FILE),
  workspacesDir: path.resolve(env.PI_WORKSPACES_DIR),
  messageEditIntervalMs: env.PI_MESSAGE_EDIT_INTERVAL_MS,
  registerCommandsOnBoot: env.PI_REGISTER_COMMANDS_ON_BOOT,
  queueDbFile: path.resolve(env.PI_QUEUE_DB_FILE),
  heartbeatIntervalMs: env.PI_HEARTBEAT_INTERVAL_MS,
};

export type AppConfig = typeof appConfig;
