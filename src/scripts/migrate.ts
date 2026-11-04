// Applies pending migrations. Runs as its own step before the app starts, never inside it.
import { databaseEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { runMigrations } from '../db/migrate.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const { DATABASE_URL } = parseEnv(databaseEnvSchema);
  await runMigrations(DATABASE_URL);
  console.log('Migrations applied.');
});
