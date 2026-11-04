import { sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { normalizeName } from './normalize.js';

export const SEARCH_LIMIT = 25;
/** Below this many characters, trigram search is slow and noisy, so only prefixes are matched. */
const SHORT_QUERY = 3;
/** Lower than pg_trgm's default of 0.6, so "legnds" still finds "League of Legends". */
const TYPO_THRESHOLD = '0.5';

export interface SearchHit {
  id: number;
  name: string;
  releaseYear: number | null;
  /** Set when the game belongs to one server rather than the shared catalog. */
  guildId: string | null;
}

interface Row extends Record<string, unknown> {
  id: number;
  name: string;
  release_year: number | null;
  guild_id: string | null;
}

/** Shared games, plus this server's own games. In DMs (no server) only shared games. */
function visible(alias: string, guildId: string | null): SQL {
  const column = sql.raw(`${alias}.guild_id`);
  return guildId === null
    ? sql`${column} IS NULL`
    : sql`(${column} IS NULL OR ${column} = ${guildId})`;
}

const toHit = (row: Row): SearchHit => ({
  id: row.id,
  name: row.name,
  releaseYear: row.release_year,
  guildId: row.guild_id === null ? null : String(row.guild_id),
});

// Hand-checked games first, then what people actually play, then the shorter, more canonical name.
const tieBreak = sql.raw('g.curated DESC, g.popularity DESC, length(g.name), g.name');

/**
 * Three stages, tested on 150,000 games: an empty query lists popular games; 1-2 letters match
 * name and alias prefixes only; longer queries rank exact, prefix, word and trigram matches; and
 * only if that finds nothing, a typo-tolerant pass runs.
 */
export async function searchGames(
  db: Db,
  query: string,
  guildId: string | null,
  limit = SEARCH_LIMIT,
): Promise<SearchHit[]> {
  const q = normalizeName(query);

  if (q.length === 0) {
    const { rows } = await db.execute<Row>(sql`
      SELECT g.id, g.name, g.release_year, g.guild_id FROM game g
      WHERE ${visible('g', guildId)}
      ORDER BY ${tieBreak} LIMIT ${limit}`);
    return rows.map(toHit);
  }

  if (q.length < SHORT_QUERY) {
    const { rows } = await db.execute<Row>(sql`
      SELECT g.id, g.name, g.release_year, g.guild_id, max(m.exact) AS exact FROM (
        SELECT g.id, (g.search_name = ${q})::int AS exact FROM game g
        WHERE g.search_name LIKE ${q + '%'} AND ${visible('g', guildId)}
        UNION ALL
        SELECT a.game_id, (a.search_alias = ${q})::int FROM game_alias a
        JOIN game g ON g.id = a.game_id
        WHERE a.search_alias LIKE ${q + '%'} AND ${visible('g', guildId)}
      ) m JOIN game g ON g.id = m.id
      GROUP BY g.id
      ORDER BY max(m.exact) DESC, ${tieBreak} LIMIT ${limit}`);
    return rows.map(toHit);
  }

  const contains = `%${q}%`;
  const { rows: main } = await db.execute<Row>(sql`
    WITH hits AS (
      SELECT g.id, CASE
          WHEN g.search_name = ${q} THEN 1.0
          WHEN g.search_name LIKE ${q + '%'} THEN 0.9
          WHEN g.search_name LIKE ${'% ' + q + '%'} THEN 0.75
          ELSE 0.6 END AS score
      FROM game g
      -- Plain LIKE only: the trigram index serves it reliably. Similarity operators here led the
      -- planner to scan every row (130 ms on 150,000 games); near misses go to the typo pass.
      WHERE g.search_name LIKE ${contains} AND ${visible('g', guildId)}
      UNION ALL
      SELECT a.game_id, CASE
          WHEN a.search_alias = ${q} THEN 1.0
          WHEN a.search_alias LIKE ${q + '%'} THEN 0.85
          ELSE similarity(${q}, a.search_alias) * 0.6 END
      FROM game_alias a JOIN game g ON g.id = a.game_id
      WHERE (a.search_alias LIKE ${q + '%'} OR a.search_alias % ${q}) AND ${visible('g', guildId)}
    )
    SELECT g.id, g.name, g.release_year, g.guild_id FROM hits h JOIN game g ON g.id = h.id
    GROUP BY g.id
    ORDER BY max(h.score) DESC, ${tieBreak} LIMIT ${limit}`);

  const hits = main.map(toHit);
  // The typo pass only runs when nothing matched: it reads many more rows, and when the normal
  // search found something the user is usually typing correctly.
  if (hits.length > 0) return hits;

  // A lower similarity threshold only for this query, so typos still find something. The planner
  // misjudges how many rows match and may scan them all (430 ms measured for "battle royal"),
  // so sequential scans are switched off for this one transaction to keep the index in use (13 ms).
  const fuzzy = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('pg_trgm.word_similarity_threshold', ${TYPO_THRESHOLD}, true),
                 set_config('enable_seqscan', 'off', true)`,
    );
    const { rows } = await tx.execute<Row>(sql`
      SELECT g.id, g.name, g.release_year, g.guild_id FROM game g
      WHERE ${q} <% g.search_name AND ${visible('g', guildId)}
      ORDER BY word_similarity(${q}, g.search_name) DESC, ${tieBreak}
      LIMIT ${limit}`);
    return rows;
  });
  return fuzzy.map(toHit);
}
