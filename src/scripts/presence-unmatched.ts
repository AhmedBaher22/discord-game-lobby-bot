// Lists game names Discord reported that match no catalog game, most seen first:
//   npm run presence:unmatched [-- --top 50]
// Add the real ones as aliases in data/catalog/curated.csv, then run npm run catalog:curated.
import { parseArgs } from 'node:util';
import { desc } from 'drizzle-orm';
import { databaseEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createDatabase } from '../db/client.js';
import { unmatchedActivityName } from '../db/schema/index.js';
import { UserFacingError } from '../errors.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const { DATABASE_URL } = parseEnv(databaseEnvSchema);
  const { values } = parseArgs({ options: { top: { type: 'string', default: '50' } } });
  const top = Number(values.top);
  if (!Number.isInteger(top) || top < 1 || top > 1000)
    throw new UserFacingError('--top must be from 1 to 1000');

  const { db, pool } = createDatabase(DATABASE_URL);
  try {
    const rows = await db
      .select()
      .from(unmatchedActivityName)
      .orderBy(desc(unmatchedActivityName.seenCount), unmatchedActivityName.searchName)
      .limit(top);
    if (rows.length === 0) {
      console.log('No unmatched game names yet.');
      return;
    }
    console.log('Seen  Last seen   Name as Discord shows it');
    for (const row of rows) {
      const seen = String(row.seenCount).padStart(4);
      console.log(`${seen}  ${row.lastSeenAt.toISOString().slice(0, 10)}  ${row.displayName}`);
    }
  } finally {
    await pool.end();
  }
});
