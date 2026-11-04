import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { game, gameMode } from '../../src/db/schema/index.js';
import { gameChoices, modeChoices } from '../../src/discord/catalog/autocomplete.js';
import { applyCurated, validateCurated } from '../../src/domain/catalog/curated.js';
import {
  addServerGame,
  addServerGameMode,
  gameRef,
  getGameView,
  listOverrides,
  pickMode,
  removeServerGame,
  resetOverrides,
  resolveGameRef,
  setOverride,
} from '../../src/domain/catalog/games.js';
import { searchGames } from '../../src/domain/catalog/search.js';
import { updateGuildSettings } from '../../src/domain/guild-settings/service.js';
import { UserFacingError } from '../../src/errors.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

const GUILD_A = '1111111111111111111';
const GUILD_B = '2222222222222222222';
const ADMIN = '3333333333333333333';

const curatedText = readFileSync(
  new URL('../../data/catalog/curated.csv', import.meta.url),
  'utf8',
);
const curated = validateCurated(curatedText).games;

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
  await applyCurated(database.db, curated);
  // Look-alike games IGDB would also hold, so ranking is tested against real competition.
  for (const [name, popularity] of [
    ['League of Angels', 0.2],
    ['Legends of Runeterra', 0.6],
    ['Rocket League Sideswipe', 0.3],
    ['Overwatch', 0.5],
    ['Valorant Mobile', 0.1],
    ['Fortnite Festival', 0.05],
  ] as const) {
    await database.db.insert(game).values({ name, searchName: name.toLowerCase(), popularity });
  }
});
afterAll(() => database.drop());

const top = async (query: string, guildId: string | null = null) =>
  (await searchGames(database.db, query, guildId)).map((hit) => hit.name);

const idOf = async (name: string) => {
  const [row] = await database.db.select({ id: game.id }).from(game).where(eq(game.name, name));
  if (!row) throw new Error(`${name} missing`);
  return row.id;
};

describe('migrations', () => {
  it('enable the trigram extension search depends on', async () => {
    const { rows } = await database.pool.query(
      `SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`,
    );
    expect(rows).toHaveLength(1);
  });
});

describe('the hand-checked list', () => {
  it('creates every game and mode, without IGDB', async () => {
    const [{ games, modes }] = (
      await database.db.execute<{ games: number; modes: number }>(sql`
        SELECT (SELECT count(*)::int FROM game WHERE curated) AS games,
               (SELECT count(*)::int FROM game_mode m JOIN game g ON g.id = m.game_id WHERE g.curated) AS modes`)
    ).rows as [{ games: number; modes: number }];
    expect(games).toBe(curated.length);
    expect(modes).toBe(curated.reduce((n, g) => n + g.modes.length, 0));
  });

  it('can be applied again without changing anything', async () => {
    const before = await database.db
      .select({ id: gameMode.id, name: gameMode.name })
      .from(gameMode);
    const summary = await applyCurated(database.db, curated);
    expect(summary).toEqual({ created: 0, updated: curated.length, uncurated: 0 });
    const after = await database.db.select({ id: gameMode.id, name: gameMode.name }).from(gameMode);
    expect(after.sort((a, b) => a.id - b.id)).toEqual(before.sort((a, b) => a.id - b.id));
  });

  it('stops curating a game removed from the list, but keeps its modes', async () => {
    const shorter = curated.filter((g) => g.name !== 'Rust');
    expect((await applyCurated(database.db, shorter)).uncurated).toBe(1);
    const view = await getGameView(database.db, await idOf('Rust'), null);
    expect(view?.game.curated).toBe(false);
    expect(view?.modes).toHaveLength(1);
    await applyCurated(database.db, curated);
  });
});

describe('search', () => {
  it.each([
    ['league', 'League of Legends'],
    ['League of Legends', 'League of Legends'],
    ['lol', 'League of Legends'],
    ['cs', 'Counter-Strike 2'],
    ['cs2', 'Counter-Strike 2'],
    ['counter strike', 'Counter-Strike 2'],
    ['wow', 'World of Warcraft'],
    ['elden', 'Elden Ring'],
    ['pokemon', 'Pokémon Unite'],
    ['valo', 'Valorant'],
    ['valorent', 'Valorant'],
    ['fortnight', 'Fortnite'],
    ['overwach', 'Overwatch 2'],
    ['r6', "Tom Clancy's Rainbow Six Siege"],
    ['pubg', 'PUBG: Battlegrounds'],
    ['gta', 'Grand Theft Auto V'],
  ])('%j finds %j first', async (query, expected) => {
    expect((await top(query))[0]).toBe(expected);
  });

  it('finds every game a typo could mean', async () => {
    // "legnds" fits Apex Legends as well as League of Legends; with IGDB popularity the more
    // played one leads, without it both must still be offered.
    expect((await top('legnds')).slice(0, 3)).toEqual(
      expect.arrayContaining(['League of Legends', 'Apex Legends']),
    );
  });

  it('lists games for an empty query, hand-checked first', async () => {
    const hits = await searchGames(database.db, '', null);
    expect(hits).toHaveLength(25);
    const [first] = await database.db
      .select()
      .from(game)
      .where(eq(game.id, hits[0]?.id ?? -1));
    expect(first?.curated).toBe(true);
  });

  it('keeps one-letter queries useful', async () => {
    expect(await top('a')).toContain('Apex Legends');
  });

  it('returns nothing for nonsense, rather than failing', async () => {
    expect(await top('zzqqxxjj')).toEqual([]);
    expect(await top('%_%')).toHaveLength(25);
  });
});

describe('party sizes per server', () => {
  it('uses hand-checked sizes, capped at the server cap', async () => {
    const lol = await resolveGameRef(database.db, 'league', GUILD_A);
    expect(pickMode(lol, 'Normal').resolved).toEqual({ size: 5, origin: 'catalog' });
    const wow = await resolveGameRef(database.db, 'World of Warcraft', GUILD_A);
    expect(pickMode(wow, 'Raid').resolved).toEqual({ size: 7, origin: 'catalog', cappedFrom: 20 });
  });

  it("follows the server's squad cap", async () => {
    await updateGuildSettings(database.db, GUILD_B, { maxSquadCap: 4 });
    const lol = await resolveGameRef(database.db, 'league', GUILD_B);
    expect(pickMode(lol, 'Normal').resolved).toEqual({ size: 4, origin: 'catalog', cappedFrom: 5 });
    await updateGuildSettings(database.db, GUILD_B, { maxSquadCap: 7 });
  });

  it('shows uncapped sizes outside a server', async () => {
    const wow = await resolveGameRef(database.db, 'wow', null);
    expect(wow.cap).toBeNull();
    expect(pickMode(wow, 'Raid').resolved).toEqual({ size: 20, origin: 'catalog' });
  });

  it('applies an override on one server only, and can reset it', async () => {
    const wowA = await resolveGameRef(database.db, 'wow', GUILD_A);
    await setOverride(database.db, GUILD_A, pickMode(wowA, 'Raid'), 8, ADMIN);
    await setOverride(database.db, GUILD_A, pickMode(wowA, 'Raid'), 9, ADMIN);

    const afterA = await resolveGameRef(database.db, gameRef(wowA.game.id), GUILD_A);
    expect(pickMode(afterA, 'Raid').resolved).toEqual({ size: 9, origin: 'override' });
    const afterB = await resolveGameRef(database.db, gameRef(wowA.game.id), GUILD_B);
    expect(pickMode(afterB, 'Raid').resolved.origin).toBe('catalog');
    expect(await listOverrides(database.db, GUILD_A)).toEqual([
      { gameId: wowA.game.id, gameName: 'World of Warcraft', modeName: 'Raid', partySize: 9 },
    ]);

    expect(await resetOverrides(database.db, GUILD_A, afterA)).toBe(1);
    expect(await listOverrides(database.db, GUILD_A)).toEqual([]);
  });

  it('refuses sizes outside 2 to 99', async () => {
    const lol = await resolveGameRef(database.db, 'league', GUILD_A);
    await expect(
      setOverride(database.db, GUILD_A, pickMode(lol, 'Normal'), 1, ADMIN),
    ).rejects.toThrow(/between 2 and 99/);
    await expect(
      setOverride(database.db, GUILD_A, pickMode(lol, 'Normal'), 100, ADMIN),
    ).rejects.toThrow(UserFacingError);
  });

  it('explains when a typed game matches nothing', async () => {
    await expect(resolveGameRef(database.db, 'zzqqxxjj', GUILD_A)).rejects.toThrow(/No game found/);
    await expect(resolveGameRef(database.db, 'game:999999', GUILD_A)).rejects.toThrow(
      /No game found/,
    );
  });
});

describe("a server's own games", () => {
  it('are visible only on that server', async () => {
    const created = await addServerGame(database.db, GUILD_A, {
      name: 'WoW Ascension',
      size: 7,
      ingameVoice: false,
    });
    expect(await top('ascension', GUILD_A)).toEqual(['WoW Ascension']);
    expect(await top('ascension', GUILD_B)).toEqual([]);
    expect(await top('ascension', null)).toEqual([]);
    expect(await getGameView(database.db, created.id, GUILD_B)).toBeUndefined();

    const view = await resolveGameRef(database.db, gameRef(created.id), GUILD_A);
    expect(view.modes.map((m) => [m.name, m.resolved.size])).toEqual([['Standard', 7]]);
  });

  it('take extra modes and refuse duplicates', async () => {
    const view = await resolveGameRef(database.db, 'WoW Ascension', GUILD_A);
    await addServerGameMode(database.db, GUILD_A, view, 'Raid', 10);
    await expect(addServerGameMode(database.db, GUILD_A, view, 'raid', 5)).rejects.toThrow(
      /already has a mode/,
    );
    const updated = await resolveGameRef(database.db, 'WoW Ascension', GUILD_A);
    expect(pickMode(updated, 'Raid').resolved).toEqual({
      size: 7,
      origin: 'catalog',
      cappedFrom: 10,
    });
    await expect(
      addServerGame(database.db, GUILD_A, { name: 'wow ascension', size: 5 }),
    ).rejects.toThrow(/already has a game called/);
  });

  it('can be removed, while shared games cannot', async () => {
    const shared = await resolveGameRef(database.db, 'Valorant', GUILD_A);
    await expect(removeServerGame(database.db, GUILD_A, shared)).rejects.toThrow(
      /shared catalog game/,
    );
    await expect(addServerGameMode(database.db, GUILD_A, shared, 'Extra', 5)).rejects.toThrow(
      /shared catalog game/,
    );

    const own = await resolveGameRef(database.db, 'WoW Ascension', GUILD_A);
    await removeServerGame(database.db, GUILD_A, own);
    expect(await top('ascension', GUILD_A)).toEqual([]);
  });

  it('refuse names with no letters or digits', async () => {
    await expect(addServerGame(database.db, GUILD_A, { name: '!!!', size: 5 })).rejects.toThrow(
      /at least one letter or digit/,
    );
  });
});

describe('autocomplete', () => {
  it('labels games with their year and server, and uses game IDs as values', async () => {
    await addServerGame(database.db, GUILD_A, { name: 'Ascension Raids', size: 7 });
    const choices = await gameChoices(database.db, 'ascension', GUILD_A);
    expect(choices).toEqual([
      { name: 'Ascension Raids · this server', value: expect.stringMatching(/^game:\d+$/) },
    ]);
    const own = await gameChoices(database.db, 'league', GUILD_A, true);
    expect(own).toEqual([]);
  });

  it("lists the chosen game's modes with their sizes", async () => {
    const lol = await idOf('League of Legends');
    const choices = await modeChoices(database.db, gameRef(lol), '', GUILD_A);
    expect(choices.map((c) => c.name)).toEqual([
      'Normal: 5 players',
      'Ranked Flex: 5 players',
      'Ranked Solo/Duo: 2 players',
      'ARAM: 5 players',
      'Arena: 2 players',
    ]);
    expect(await modeChoices(database.db, gameRef(lol), 'ar', GUILD_A)).toHaveLength(2);
    expect(await modeChoices(database.db, null, '', GUILD_A)).toEqual([]);
    expect(await modeChoices(database.db, 'zzqqxxjj', '', GUILD_A)).toEqual([]);
  });
});
