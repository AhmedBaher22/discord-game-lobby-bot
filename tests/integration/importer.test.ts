import { eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catalogImportRun, game, gameAlias, gameMode } from '../../src/db/schema/index.js';
import { applyCurated, validateCurated } from '../../src/domain/catalog/curated.js';
import {
  getGameView,
  pickMode,
  resolveGameRef,
  setOverride,
} from '../../src/domain/catalog/games.js';
import { searchGames } from '../../src/domain/catalog/search.js';
import { IgdbClient } from '../../src/integrations/igdb/client.js';
import {
  ImportAlreadyRunningError,
  runCatalogImport,
} from '../../src/integrations/igdb/importer.js';
import { RateLimiter } from '../../src/integrations/igdb/limiter.js';
import { createTestDatabase, silentLogger, type TestDatabase } from './helpers.js';

const GUILD = '1111111111111111111';

/** IGDB as its documentation describes it, serving a small fixed catalog. */
function fakeIgdb(games: Array<Record<string, unknown>>) {
  const calls: string[] = [];
  const reply = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.startsWith('https://id.twitch.tv'))
      return reply({ access_token: 'tok', expires_in: 5_000_000 });
    const endpoint = href.split('/v4/')[1] ?? '';
    const body = String(init?.body ?? '');
    calls.push(`${endpoint}: ${body}`);
    switch (endpoint) {
      case 'game_modes':
        return reply([
          { id: 1, name: 'Single player' },
          { id: 2, name: 'Multiplayer' },
          { id: 3, name: 'Co-operative' },
          { id: 5, name: 'Massively Multiplayer Online (MMO)' },
          { id: 6, name: 'Battle Royale' },
        ]);
      case 'game_types':
        return reply([
          { id: 0, type: 'Main Game' },
          { id: 1, type: 'DLC' },
          { id: 4, type: 'Standalone Expansion' },
          { id: 8, type: 'Remake' },
          { id: 9, type: 'Remaster' },
          { id: 10, type: 'Expanded Game' },
        ]);
      case 'external_game_sources':
        return reply([
          { id: 1, name: 'Steam' },
          { id: 5, name: 'GOG' },
        ]);
      case 'games': {
        const after = Number(/id > (\d+)/.exec(body)?.[1] ?? 0);
        const since = /updated_at > (\d+)/.exec(body)?.[1];
        const page = games
          .filter((g) => (g.id as number) > after)
          .filter((g) => since === undefined || (g.updated_at as number) > Number(since))
          .slice(0, Number(/limit (\d+)/.exec(body)?.[1] ?? 500));
        return reply(page);
      }
      case 'popularity_types':
        return reply([
          { id: 1, name: 'Visits' },
          { id: 5, name: '24hr Peak Players' },
        ]);
      case 'popularity_primitives': {
        if (!body.includes('offset 0;')) return reply([]);
        return reply(
          /popularity_type = 5/.test(body)
            ? [
                { game_id: 115, value: 900000 },
                { game_id: 5000, value: 10 },
              ]
            : [{ game_id: 1905, value: '5000.5' }],
        );
      }
      default:
        return new Response('unknown endpoint', { status: 404 });
    }
  };
  const store = new Map<string, string>();
  const redis = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => store.set(k, v) && 'OK',
    del: async (k: string) => (store.delete(k) ? 1 : 0),
  } as unknown as Redis;
  const igdb = new IgdbClient({
    clientId: 'id',
    clientSecret: 'secret',
    redis,
    logger: silentLogger,
    fetch: fetch as typeof globalThis.fetch,
    limiter: new RateLimiter({ perSecond: 1000, maxInFlight: 8 }),
    sleep: async () => undefined,
  });
  return { igdb, calls };
}

const NOW = Math.floor(Date.now() / 1000);
const igdbGames = [
  {
    id: 115,
    name: 'League of Legends',
    slug: 'league-of-legends',
    updated_at: NOW - 1000,
    first_release_date: 1256860800,
    cover: { image_id: 'co49wj' },
    alternative_names: [{ name: 'LoL' }, { name: 'LoL: League of Legends' }],
    multiplayer_modes: [{ onlinemax: 10 }],
    external_games: [],
  },
  {
    id: 1905,
    name: 'Fortnite',
    slug: 'fortnite',
    updated_at: NOW - 1000,
    multiplayer_modes: [{ onlinemax: 100 }],
  },
  {
    id: 5000,
    name: 'Tiny Co-op Adventure',
    slug: 'tiny-co-op-adventure',
    updated_at: NOW - 1000,
    first_release_date: 1600000000,
    multiplayer_modes: [{ onlinemax: 4, onlinecoopmax: 4 }, { onlinecoopmax: 2 }],
    external_games: [{ uid: '987654', external_game_source: 1 }],
  },
  {
    id: 5001,
    name: 'Huge Arena Shooter',
    slug: 'huge-arena-shooter',
    updated_at: NOW - 1000,
    multiplayer_modes: [{ onlinemax: 64 }],
  },
  // A different game sharing an alias with a curated one; it must not be linked to it.
  { id: 4999, name: 'Overwatch', slug: 'overwatch', updated_at: NOW - 1000 },
];

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
  const text = [
    'game,igdb_slug,igdb_id,mode,party_size,default,cap_exempt,ingame_voice,aliases,verified,notes',
    'League of Legends,,,Normal,5,yes,no,no,lol,no,',
    'League of Legends,,,ARAM,5,no,no,,,,',
    'Overwatch 2,,,Quick Play,5,yes,no,yes,overwatch|ow2,no,',
    'Fortnite,,,Squads,4,yes,no,yes,fn,no,',
  ].join('\n');
  await applyCurated(database.db, validateCurated(text).games);
});
afterAll(() => database.drop());

const byName = async (name: string) => database.db.select().from(game).where(eq(game.name, name));

describe('catalog import', () => {
  it('imports multiplayer games and links the hand-checked ones', async () => {
    const { igdb, calls } = fakeIgdb(igdbGames);
    const summary = await runCatalogImport({
      db: database.db,
      igdb,
      logger: silentLogger,
      kind: 'incremental',
    });

    // No earlier run, so incremental becomes full; only multiplayer main games are asked for.
    expect(summary).toMatchObject({
      kind: 'full',
      gamesUpserted: 5,
      gamesLinked: 2,
      unlinkedCurated: ['Overwatch 2'],
    });
    const gamesQuery = calls.find((c) => c.startsWith('games:')) ?? '';
    expect(gamesQuery).toContain('game_modes = (2,3,5,6)');
    expect(gamesQuery).toContain('game_type = (0,4,8,9,10)');
    expect(gamesQuery).toContain('version_parent = null');

    // League of Legends: one row, the curated one, now carrying IGDB's data; sizes untouched.
    const lol = await byName('League of Legends');
    expect(lol).toHaveLength(1);
    expect(lol[0]).toMatchObject({
      igdbId: 115,
      curated: true,
      coverImageId: 'co49wj',
      releaseYear: 2009,
    });
    const lolView = await getGameView(database.db, lol[0]?.id ?? -1, GUILD);
    expect(lolView?.modes.map((m) => [m.name, m.partySize, m.sizeSource])).toEqual([
      ['Normal', 5, 'curated'],
      ['ARAM', 5, 'curated'],
    ]);
    expect(lol[0]?.popularity).toBeCloseTo(1, 3);

    // The 2016 "Overwatch" stays its own game, despite being an alias of Overwatch 2.
    const ow = await byName('Overwatch 2');
    expect(ow[0]?.igdbId).toBeNull();
    expect((await byName('Overwatch'))[0]?.igdbId).toBe(4999);
  });

  it('estimates sizes only from numbers that can be one party', async () => {
    const coop = await resolveGameRef(database.db, 'tiny co-op', GUILD);
    expect(coop.game).toMatchObject({
      steamAppId: 987654,
      igdbOnlineMax: 4,
      igdbCoopMax: 4,
      releaseYear: 2020,
    });
    expect(coop.modes.map((m) => [m.name, m.partySize, m.sizeSource])).toEqual([
      ['Standard', 4, 'igdb_coop'],
    ]);

    const huge = await resolveGameRef(database.db, 'huge arena', GUILD);
    expect(huge.modes.map((m) => [m.partySize, m.sizeSource])).toEqual([[null, 'estimated']]);
    expect(pickMode(huge, null).resolved).toEqual({ size: 7, origin: 'estimated' });
  });

  it('makes imported games searchable, by name and IGDB alias', async () => {
    const hits = await searchGames(database.db, 'tiny', GUILD);
    expect(hits[0]?.name).toBe('Tiny Co-op Adventure');
    const alias = await database.db
      .select()
      .from(gameAlias)
      .where(eq(gameAlias.searchAlias, 'lol league of legends'));
    expect(alias).toHaveLength(1);
  });

  it('changes nothing when IGDB has no changes, and keeps server overrides', async () => {
    const coop = await resolveGameRef(database.db, 'tiny co-op', GUILD);
    await setOverride(database.db, GUILD, pickMode(coop, null), 3, '3333333333333333333');
    const before = await database.db.select().from(gameMode).orderBy(gameMode.id);

    const { igdb, calls } = fakeIgdb(igdbGames);
    const summary = await runCatalogImport({
      db: database.db,
      igdb,
      logger: silentLogger,
      kind: 'incremental',
    });
    expect(summary.kind).toBe('incremental');
    expect(summary.gamesUpserted).toBe(0);
    expect(calls.find((c) => c.startsWith('games:'))).toMatch(/updated_at > \d+/);

    expect(await database.db.select().from(gameMode).orderBy(gameMode.id)).toEqual(before);
    const after = await resolveGameRef(database.db, 'tiny co-op', GUILD);
    expect(pickMode(after, null).resolved).toEqual({ size: 3, origin: 'override' });
  });

  it('a full re-import updates IGDB data but never hand-checked sizes or names', async () => {
    const changed = igdbGames.map((g) =>
      g.id === 115
        ? {
            ...g,
            name: 'League of Legends (renamed)',
            multiplayer_modes: [{ onlinecoopmax: 3 }],
            cover: { image_id: 'new' },
          }
        : g,
    );
    const { igdb } = fakeIgdb(changed);
    const summary = await runCatalogImport({
      db: database.db,
      igdb,
      logger: silentLogger,
      kind: 'full',
    });
    expect(summary.gamesUpserted).toBe(5);
    const [lol] = await database.db.select().from(game).where(eq(game.igdbId, 115));
    expect(lol).toMatchObject({ name: 'League of Legends', coverImageId: 'new', curated: true });
    const view = await getGameView(database.db, lol?.id ?? -1, GUILD);
    expect(view?.modes.map((m) => [m.name, m.partySize, m.sizeSource])).toEqual([
      ['Normal', 5, 'curated'],
      ['ARAM', 5, 'curated'],
    ]);
  });

  it('applying the list after an import attaches to the IGDB game instead of duplicating it', async () => {
    const text = [
      'game,igdb_slug,igdb_id,mode,party_size,default,cap_exempt,ingame_voice,aliases,verified,notes',
      'Tiny Co-op Adventure,,,Campaign,2,yes,no,no,,yes,',
    ].join('\n');
    const summary = await applyCurated(database.db, validateCurated(text).games);
    expect(summary.created).toBe(0);
    const rows = await byName('Tiny Co-op Adventure');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ igdbId: 5000, curated: true });
    const view = await getGameView(database.db, rows[0]?.id ?? -1, GUILD);
    expect(view?.modes.map((m) => [m.name, m.partySize, m.sizeSource])).toEqual([
      ['Campaign', 2, 'curated'],
    ]);
  });

  it('refuses to run twice at once, and clears a run that crashed', async () => {
    const [running] = await database.db
      .insert(catalogImportRun)
      .values({ kind: 'full' })
      .returning({ id: catalogImportRun.id });
    const { igdb } = fakeIgdb(igdbGames);
    await expect(
      runCatalogImport({ db: database.db, igdb, logger: silentLogger, kind: 'full' }),
    ).rejects.toBeInstanceOf(ImportAlreadyRunningError);

    await database.db.execute(
      sql`UPDATE catalog_import_run SET started_at = now() - interval '3 hours' WHERE id = ${running?.id ?? -1}`,
    );
    await expect(
      runCatalogImport({ db: database.db, igdb, logger: silentLogger, kind: 'full' }),
    ).resolves.toMatchObject({ gamesUpserted: 5 });
    const [stale] = await database.db
      .select()
      .from(catalogImportRun)
      .where(eq(catalogImportRun.id, running?.id ?? -1));
    expect(stale).toMatchObject({
      status: 'failed',
      error: 'Abandoned: the process stopped mid-run',
    });
  });

  it('records a failed run with its error', async () => {
    const { igdb } = fakeIgdb([{ id: 1, name: 42 }]);
    await expect(
      runCatalogImport({ db: database.db, igdb, logger: silentLogger, kind: 'full' }),
    ).rejects.toThrow(/unexpected shape/);
    const [last] = await database.db
      .select()
      .from(catalogImportRun)
      .orderBy(sql`${catalogImportRun.id} DESC`)
      .limit(1);
    expect(last).toMatchObject({ status: 'failed' });
    expect(last?.error).toMatch(/unexpected shape/);
  });
});
