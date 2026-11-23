import { promisify } from 'node:util';
import { Status, type Client } from 'discord.js';
import type { Worker } from 'bullmq';
import { appEnvSchema, EnvError, loadDotEnv, parseEnv } from './config/env.js';
import { createDatabase, pingDatabase } from './db/client.js';
import { createDiscordClient, createRestClient, describeLoginError } from './discord/client.js';
import { registerEvents } from './discord/events.js';
import { PlayerRuntime } from './discord/players/runtime.js';
import { createHealthServer, type HealthChecks } from './health.js';
import { createLogger } from './logger.js';
import { createProducerConnection, createWorkerConnection } from './queue/connection.js';
import { createJobHandlers } from './queue/handlers/index.js';
import { createSystemQueue, registerSchedulers } from './queue/queues.js';
import { createWorker } from './queue/worker.js';
import { IgdbClient } from './integrations/igdb/client.js';
import { runCatalogImport } from './integrations/igdb/importer.js';

const SHUTDOWN_TIMEOUT_MS = 15_000;

async function main(): Promise<void> {
  loadDotEnv();
  const env = parseEnv(appEnvSchema);
  const logger = createLogger({
    level: env.LOG_LEVEL,
    pretty: env.NODE_ENV !== 'production',
    secrets: [env.DISCORD_TOKEN, env.DATABASE_URL, env.REDIS_URL, env.IGDB_CLIENT_SECRET ?? ''],
  });

  const runsBot = env.PROCESS_ROLE !== 'worker';
  const runsWorker = env.PROCESS_ROLE !== 'bot';
  logger.info({ role: env.PROCESS_ROLE }, 'Starting');

  const { db, pool } = createDatabase(env.DATABASE_URL);
  pool.on('error', (err) => logger.error({ err }, 'Postgres pool error'));

  const redis = createProducerConnection(env.REDIS_URL, logger);
  const queue = createSystemQueue(redis);
  queue.on('error', (err) => logger.error({ err }, 'Queue error'));
  await queue.waitUntilReady();

  const checks: HealthChecks = {
    database: () => pingDatabase(db).then(() => true),
    redis: () => redis.ping().then((reply) => reply === 'PONG'),
  };

  let worker: Worker | undefined;
  if (runsWorker) {
    const igdb =
      env.IGDB_CLIENT_ID && env.IGDB_CLIENT_SECRET
        ? new IgdbClient({
            clientId: env.IGDB_CLIENT_ID,
            clientSecret: env.IGDB_CLIENT_SECRET,
            redis,
            logger,
          })
        : undefined;
    if (!igdb) logger.info('IGDB not configured: the catalog uses the hand-checked list only');
    const handlers = createJobHandlers({
      rest: createRestClient(env.DISCORD_TOKEN),
      logger,
      lobbies: { db, queue, redis, botId: env.DISCORD_APP_ID },
      catalogImport: igdb
        ? async (kind) => {
            await runCatalogImport({ db, igdb, logger, kind });
          }
        : undefined,
    });
    worker = createWorker({
      connection: createWorkerConnection(env.REDIS_URL, logger),
      handlers,
      logger,
    });
    await worker.waitUntilReady();
    await registerSchedulers(queue, { catalogImport: igdb !== undefined });
    checks.worker = () => worker?.isRunning() ?? false;
    logger.info('Worker running');
  }

  let client: Client | undefined;
  let events: { stop(): Promise<void> } | undefined;
  if (runsBot) {
    client = createDiscordClient();
    events = registerEvents({ client, db, redis, queue, logger, players: new PlayerRuntime(db) });
    checks.discord = () => client?.ws.status === Status.Ready;
  }

  const health = createHealthServer(checks);
  health.listen(env.HEALTH_PORT, () =>
    logger.info({ port: env.HEALTH_PORT }, 'Health endpoint up'),
  );

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'Shutting down');
    setTimeout(() => {
      logger.error('Shutdown timed out');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();

    // Stop taking work first, then release what that work depends on.
    await worker?.close();
    await events?.stop();
    await client?.destroy();
    await promisify(health.close.bind(health))();
    await queue.close();
    await pool.end();
    redis.disconnect();
    logger.info('Stopped');
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      shutdown(signal).catch((err: unknown) => {
        logger.error({ err }, 'Shutdown failed');
        process.exit(1);
      });
    });
  }

  process.on('unhandledRejection', (reason) =>
    logger.error({ err: reason }, 'Unhandled rejection'),
  );
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });

  if (client) {
    try {
      await client.login(env.DISCORD_TOKEN);
    } catch (error) {
      const explanation = describeLoginError(error);
      if (!explanation) throw error;
      logger.fatal(explanation);
      process.exit(1);
    }
  }
}

main().catch((error: unknown) => {
  // Before the logger exists, or a startup failure. Env errors name variables, never values.
  console.error(error instanceof EnvError ? error.message : error);
  process.exit(1);
});
