// Lists the most popular games that aren't hand-checked yet, in the curated list's format:
//   npm run catalog:review-export -- --top 300 [--out review.csv]
// Fill in party_size and modes, then move the rows into data/catalog/curated.csv.
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { databaseEnvSchema, loadDotEnv, parseEnv } from '../config/env.js';
import { createDatabase } from '../db/client.js';
import { game, gameMode } from '../db/schema/index.js';
import { CURATED_COLUMNS, toCsvField } from '../domain/catalog/curated.js';
import { UserFacingError } from '../errors.js';
import { runCli } from './cli.js';

await runCli(async () => {
  loadDotEnv();
  const { DATABASE_URL } = parseEnv(databaseEnvSchema);
  const { values } = parseArgs({
    options: { top: { type: 'string', default: '300' }, out: { type: 'string' } },
  });
  const top = Number(values.top);
  if (!Number.isInteger(top) || top < 1 || top > 5000)
    throw new UserFacingError('--top must be from 1 to 5000');

  const { db, pool } = createDatabase(DATABASE_URL);
  try {
    const rows = await db
      .select({
        name: game.name,
        slug: game.slug,
        igdbId: game.igdbId,
        releaseYear: game.releaseYear,
        onlineMax: game.igdbOnlineMax,
        coopMax: game.igdbCoopMax,
        popularity: game.popularity,
        partySize: gameMode.partySize,
      })
      .from(game)
      .leftJoin(gameMode, and(eq(gameMode.gameId, game.id), eq(gameMode.isDefault, true)))
      .where(and(eq(game.curated, false), isNull(game.guildId)))
      .orderBy(desc(game.popularity))
      .limit(top);

    const lines = [CURATED_COLUMNS.join(',')];
    for (const row of rows) {
      const notes =
        `${row.releaseYear ?? 'year unknown'}; IGDB online max ${row.onlineMax ?? '-'}, ` +
        `co-op max ${row.coopMax ?? '-'}; popularity ${row.popularity.toFixed(3)}`;
      lines.push(
        [
          row.name,
          row.slug,
          row.igdbId,
          'Standard',
          row.partySize,
          'yes',
          'no',
          'no',
          '',
          'no',
          notes,
        ]
          .map(toCsvField)
          .join(','),
      );
    }
    const csv = `${lines.join('\n')}\n`;
    if (values.out) {
      writeFileSync(values.out, csv);
      console.log(`Wrote ${rows.length} games to ${values.out}`);
    } else {
      process.stdout.write(csv);
    }
  } finally {
    await pool.end();
  }
});
