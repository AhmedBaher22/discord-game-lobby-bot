import { z } from 'zod';

/** Loads .env when present. Containers and CI pass real variables, so a missing file is fine. */
export function loadDotEnv(path = '.env'): void {
  try {
    process.loadEnvFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord ID (17-20 digits)');
/** Treats `NAME=` in .env the same as leaving the variable out. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

export const discordEnvSchema = z.object({
  DISCORD_TOKEN: z.string().min(1),
  DISCORD_APP_ID: snowflake,
  DEV_GUILD_ID: optional(snowflake),
});

export const databaseEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

export const appEnvSchema = discordEnvSchema.extend({
  ...databaseEnvSchema.shape,
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  PROCESS_ROLE: z.enum(['all', 'bot', 'worker']).default('all'),
  HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
});

export type AppEnv = z.infer<typeof appEnvSchema>;

export class EnvError extends Error {
  override name = 'EnvError';
}

/** Validates a schema against the environment and names each bad variable, never its value. */
export function parseEnv<T extends z.ZodType>(
  schema: T,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.');
    return source[name] ? `${name}: ${issue.message}` : `${name}: missing`;
  });
  throw new EnvError(`Invalid environment. See .env.example.\n  ${problems.join('\n  ')}`);
}
