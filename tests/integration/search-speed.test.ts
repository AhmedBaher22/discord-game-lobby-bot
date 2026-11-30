import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyCurated, validateCurated } from '../../src/domain/catalog/curated.js';
import { searchGames } from '../../src/domain/catalog/search.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

const CATALOG_SIZE = 150_000;
// GitHub's shared runners measure about 2.5x slower than a developer PC and vary run to run, so CI
// gets proportionally more room. A real regression (a full table scan) costs hundreds of ms, far
// beyond either budget. The release pipeline runs these tests before every deploy, so a flaky
// timing would block releases.
const SLOWDOWN = process.env.CI ? 2.5 : 1;
const BUDGET_MS = 50 * SLOWDOWN;
const TYPO_BUDGET_MS = 150 * SLOWDOWN;

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
  await applyCurated(
    database.db,
    validateCurated(
      readFileSync(new URL('../../data/catalog/curated.csv', import.meta.url), 'utf8'),
    ).games,
  );
  // A catalog the size of IGDB's. Names are two made-up words plus one of 100 common game words,
  // so a word like "legends" appears in about 1% of names, as in real catalogs.
  await database.db.execute(sql`
    INSERT INTO game (name, search_name, popularity)
    SELECT n, lower(n), random() * 0.5 FROM (
      SELECT initcap(substr(md5(g::text), 1, 6)) || ' ' || initcap(substr(md5((g * 7)::text), 3, 7)) || ' ' ||
             (string_to_array('Quest Wars Arena Tactics Hunters Royale Rally Legends Craft Island Heroes Strike Saga Online Party Legend Dungeon Racing Space Ninja Battle Kingdom Pixel Shadow Iron Zombie Empire Galaxy Dragon Knight Souls Rising Tales World Origins Simulator Defense Frontier Odyssey Chronicles Survival Rivals League Champions Squad Tycoon Farm Kart Golf Soccer Hockey Racer Pirates Robots Monsters Magic Heist Escape Horror Night Sky Ocean Mountain Forest Desert Castle City Station Planet Colony Fleet Legacy Revenge Reborn Ultimate Deluxe Remastered Arcade Puzzle Blocks Cards Chess Poker Casino Dice Trivia Words Party Brawl Clash Duel Siege Raid Storm Fire Ice Thunder Light Dark Steel Gold Silver Crystal', ' '))[1 + floor(random() * 100)] AS n
      FROM generate_series(1, ${CATALOG_SIZE - 200}) g) s`);
  await database.db.execute(sql`ANALYZE game`);
}, 120_000);
afterAll(() => database.drop());

/** Median of five timed runs, after one warm-up run. */
async function medianMs(query: string): Promise<number> {
  await searchGames(database.db, query, '1111111111111111111');
  const times: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const started = performance.now();
    await searchGames(database.db, query, '1111111111111111111');
    times.push(performance.now() - started);
  }
  return times.sort((x, y) => x - y)[2] ?? Infinity;
}

describe(`search over ${CATALOG_SIZE.toLocaleString('en')} games`, () => {
  it.each(['', 'a', 'cs', 'lol', 'league', 'legend', 'online', 'battle royale'])(
    `answers %j within ${BUDGET_MS} ms`,
    async (query) => {
      expect(await medianMs(query)).toBeLessThan(BUDGET_MS);
    },
  );

  // These match nothing exactly, so the typo pass runs too. It reads more rows, and only runs
  // when the normal search found nothing. Discord allows 3,000 ms.
  it.each(['legnds', 'valorent', 'fortnight', 'battle royal', 'zzqqxxjj'])(
    `answers %j, which needs the typo pass, within ${TYPO_BUDGET_MS} ms`,
    async (query) => {
      expect(await medianMs(query)).toBeLessThan(TYPO_BUDGET_MS);
    },
  );

  it('still ranks the famous game first among thousands of look-alikes', async () => {
    expect((await searchGames(database.db, 'league', null))[0]?.name).toBe('League of Legends');
    const typo = (await searchGames(database.db, 'legnds', null))
      .slice(0, 3)
      .map((hit) => hit.name);
    expect(typo).toEqual(expect.arrayContaining(['League of Legends', 'Apex Legends']));
    expect((await searchGames(database.db, 'cs', null))[0]?.name).toBe('Counter-Strike 2');
  });
});
