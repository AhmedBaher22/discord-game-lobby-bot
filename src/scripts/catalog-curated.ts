// Applies the hand-checked list: npm run catalog:curated [-- --file path] [-- --check]
// --check only validates the file, without touching the database.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { databaseEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createDatabase } from '../db/client.js';
import { applyCurated, validateCurated } from '../domain/catalog/curated.js';
import { runCli } from './cli.js';

export const CURATED_FILE = fileURLToPath(
  new URL('../../data/catalog/curated.csv', import.meta.url),
);

await runCli(async () => {
  const { values } = parseArgs({
    options: {
      file: { type: 'string', default: CURATED_FILE },
      check: { type: 'boolean', default: false },
    },
  });

  const { games, errors } = validateCurated(readFileSync(values.file, 'utf8'));
  if (errors.length > 0) {
    console.error(`${values.file} has ${errors.length} problem(s):\n  ${errors.join('\n  ')}`);
    process.exit(1);
  }
  const modes = games.reduce((total, game) => total + game.modes.length, 0);
  const verified = games.filter((game) => game.verified).length;
  console.log(`${games.length} games, ${modes} modes, ${verified} marked verified.`);

  if (!values.check) {
    loadDotEnv();
    const { DATABASE_URL } = parseEnv(databaseEnvSchema);
    const { db, pool } = createDatabase(DATABASE_URL);
    try {
      const summary = await applyCurated(db, games);
      console.log(
        `Applied: ${summary.created} created, ${summary.updated} updated, ${summary.uncurated} no longer in the list.`,
      );
    } finally {
      await pool.end();
    }
  }
});
