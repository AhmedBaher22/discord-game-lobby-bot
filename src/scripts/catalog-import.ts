// Imports multiplayer games from IGDB: npm run catalog:import [-- --full]
// Without --full, only games IGDB changed since the last successful import are fetched.
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { databaseEnvSchema, igdbEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createDatabase } from '../db/client.js';
import { IgdbClient } from '../integrations/igdb/client.js';
import { runCatalogImport } from '../integrations/igdb/importer.js';
import { createLogger } from '../logger.js';
import { createWorkerConnection } from '../queue/connection.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const env = parseEnv(
    databaseEnvSchema.extend({
      ...igdbEnvSchema.shape,
      REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    }),
  );
  const { values } = parseArgs({ options: { full: { type: 'boolean', default: false } } });
  const logger = createLogger({
    level: 'info',
    pretty: process.env.NODE_ENV !== 'production',
    secrets: [env.IGDB_CLIENT_SECRET, env.DATABASE_URL],
  });

  const { db, pool } = createDatabase(env.DATABASE_URL);
  const redis = createWorkerConnection(env.REDIS_URL, logger);
  try {
    const igdb = new IgdbClient({
      clientId: env.IGDB_CLIENT_ID,
      clientSecret: env.IGDB_CLIENT_SECRET,
      redis,
      logger,
    });
    const summary = await runCatalogImport({
      db,
      igdb,
      logger,
      kind: values.full ? 'full' : 'incremental',
    });
    console.log(
      `${summary.kind} import: ${summary.gamesUpserted} games stored, ${summary.gamesLinked} hand-checked games linked, ` +
        `${summary.popularityScored} popularity scores, ${(summary.durationMs / 1000).toFixed(1)} s`,
    );
    if (summary.unlinkedCurated.length > 0) {
      console.log(
        `Not matched to IGDB (add igdb_id or igdb_slug in curated.csv): ${summary.unlinkedCurated.join(', ')}`,
      );
    }
  } finally {
    await pool.end();
    redis.disconnect();
  }
});
