import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { unmatchedActivityName } from '../../db/schema/index.js';
import { normalizeName, truncate } from './normalize.js';

const DEFAULT_TTL_MS = 6 * 3_600_000;
const MAX_CACHED = 20_000;

interface Cached {
  gameId: number | null;
  at: number;
}

/**
 * Turns a game name as Discord reports it ("VALORANT", "Overwatch® 2") into a shared catalog game:
 * an exact name first, then an exact alias, the most popular match winning. Results, including
 * misses, are kept in memory, so presence updates rarely reach the database.
 */
export class ActivityMatcher {
  private readonly cache = new Map<string, Cached>();

  constructor(
    private readonly db: Db,
    private readonly options: { ttlMs?: number; now?: () => number } = {},
  ) {}

  async match(name: string): Promise<number | null> {
    const key = normalizeName(name);
    if (key === '') return null;
    const now = this.options.now?.() ?? Date.now();
    const cached = this.cache.get(key);
    if (cached && now - cached.at < (this.options.ttlMs ?? DEFAULT_TTL_MS)) return cached.gameId;

    const { rows } = await this.db.execute<{ id: number }>(sql`
      SELECT id FROM (
        (SELECT g.id, 0 AS via, g.curated, g.popularity FROM game g
         WHERE g.search_name = ${key} AND g.guild_id IS NULL)
        UNION ALL
        (SELECT g.id, 1, g.curated, g.popularity FROM game_alias a JOIN game g ON g.id = a.game_id
         WHERE a.search_alias = ${key} AND g.guild_id IS NULL)
      ) m
      ORDER BY via, curated DESC, popularity DESC, id LIMIT 1`);
    const gameId = rows[0]?.id ?? null;

    if (this.cache.size >= MAX_CACHED) this.cache.clear();
    this.cache.set(key, { gameId, at: now });
    return gameId;
  }

  async matchAll(names: readonly string[]): Promise<{ matched: number[]; unmatched: string[] }> {
    const matched = new Set<number>();
    const unmatched: string[] = [];
    for (const name of names) {
      const id = await this.match(name);
      if (id === null) unmatched.push(name);
      else matched.add(id);
    }
    return { matched: [...matched], unmatched };
  }

  /** Forget everything, for example after the catalog changed. */
  clear(): void {
    this.cache.clear();
  }
}

/**
 * Counts game names that matched nothing, so the common ones can become aliases. Holds names only,
 * never who played them. Sightings are buffered and written in one statement per flush.
 */
export class UnmatchedNames {
  private readonly pending = new Map<string, { display: string; count: number }>();

  note(displayName: string): void {
    const key = normalizeName(displayName).slice(0, 200);
    if (key === '') return;
    const entry = this.pending.get(key);
    if (entry) entry.count += 1;
    else this.pending.set(key, { display: truncate(displayName.trim(), 100), count: 1 });
  }

  get size(): number {
    return this.pending.size;
  }

  async flush(db: Db): Promise<number> {
    if (this.pending.size === 0) return 0;
    const rows = [...this.pending].map(([searchName, { display, count }]) => ({
      searchName,
      displayName: display,
      seenCount: count,
    }));
    this.pending.clear();
    await db
      .insert(unmatchedActivityName)
      .values(rows)
      .onConflictDoUpdate({
        target: unmatchedActivityName.searchName,
        set: {
          seenCount: sql`${unmatchedActivityName.seenCount} + excluded.seen_count`,
          displayName: sql`excluded.display_name`,
          lastSeenAt: sql`now()`,
        },
      });
    return rows.length;
  }
}
