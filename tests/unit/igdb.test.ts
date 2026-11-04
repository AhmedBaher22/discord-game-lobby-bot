import { pino } from 'pino';
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { IgdbClient, IgdbError } from '../../src/integrations/igdb/client.js';
import { RateLimiter } from '../../src/integrations/igdb/limiter.js';
import { mapIgdbGame, matchIds } from '../../src/integrations/igdb/catalog-source.js';
import { z } from 'zod';

const logger = pino({ level: 'silent' });

describe('RateLimiter', () => {
  it("spaces starts at IGDB's 4 per second", async () => {
    // With the clock frozen, each call must wait 250 ms longer than the one before it.
    const waits: number[] = [];
    const limiter = new RateLimiter({
      perSecond: 4,
      maxInFlight: 8,
      now: () => 0,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await Promise.all(Array.from({ length: 6 }, () => limiter.run(async () => undefined)));
    expect(waits).toEqual([250, 500, 750, 1000, 1250]);
  });

  it('never runs more than allowed at once', async () => {
    const limiter = new RateLimiter({ perSecond: 1000, maxInFlight: 3 });
    let running = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        limiter.run(async () => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((resolve) => setTimeout(resolve, 20));
          running -= 1;
        }),
      ),
    );
    expect(peak).toBe(3);
  });

  it('keeps going after a task fails', async () => {
    const limiter = new RateLimiter({ perSecond: 1000, maxInFlight: 1 });
    await expect(limiter.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow(
      'boom',
    );
    await expect(limiter.run(async () => 'ok')).resolves.toBe('ok');
  });
});

function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    redis: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
        return 'OK';
      }),
      del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    } as unknown as Redis,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(fetch: typeof globalThis.fetch, redis = fakeRedis().redis) {
  return new IgdbClient({
    clientId: 'id',
    clientSecret: 'secret',
    redis,
    logger,
    fetch,
    limiter: new RateLimiter({ perSecond: 1000, maxInFlight: 8 }),
    sleep: async () => undefined,
  });
}

const tokenResponse = () =>
  json({ access_token: 'tok-1', expires_in: 5_000_000, token_type: 'bearer' });
const schema = z.object({ id: z.number() });

describe('IgdbClient', () => {
  it('gets a token once, caches it, and sends IGDB the right headers', async () => {
    const { redis, store } = fakeRedis();
    const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).startsWith('https://id.twitch.tv') ? tokenResponse() : json([{ id: 1 }]),
    );
    const igdb = client(fetch as typeof globalThis.fetch, redis);
    await igdb.query('games', 'fields id;', schema);
    await igdb.query('games', 'fields id;', schema);

    const tokenCalls = fetch.mock.calls.filter(([url]) =>
      String(url).startsWith('https://id.twitch.tv'),
    );
    expect(tokenCalls).toHaveLength(1);
    expect(store.get('igdb:token')).toBe('tok-1');
    const init = fetch.mock.calls.find(([url]) => String(url).includes('/v4/games'))?.[1];
    expect(init?.headers).toMatchObject({ 'Client-ID': 'id', Authorization: 'Bearer tok-1' });
    expect(init?.body).toBe('fields id;');
    // The token is kept until a day before Twitch says it expires.
    expect(vi.mocked(redis.set).mock.calls[0]?.slice(2)).toEqual(['EX', 5_000_000 - 86_400]);
  });

  it('replaces a rejected token exactly once', async () => {
    const { redis, store } = fakeRedis();
    store.set('igdb:token', 'stale');
    let igdbCalls = 0;
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).startsWith('https://id.twitch.tv')) return tokenResponse();
      igdbCalls += 1;
      return igdbCalls === 1 ? json({ message: 'unauthorized' }, 401) : json([{ id: 2 }]);
    });
    await expect(
      client(fetch as typeof globalThis.fetch, redis).query('games', '', schema),
    ).resolves.toEqual([{ id: 2 }]);
    expect(store.get('igdb:token')).toBe('tok-1');
  });

  it('fails clearly when even a fresh token is rejected', async () => {
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).startsWith('https://id.twitch.tv') ? tokenResponse() : json({}, 401),
    );
    await expect(
      client(fetch as typeof globalThis.fetch).query('games', '', schema),
    ).rejects.toThrow(/HTTP 401/);
  });

  it('retries 429 and 5xx responses, then succeeds', async () => {
    const replies = [json({}, 429), json({}, 503), json([{ id: 3 }])];
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).startsWith('https://id.twitch.tv')
        ? tokenResponse()
        : (replies.shift() as Response),
    );
    await expect(
      client(fetch as typeof globalThis.fetch).query('games', '', schema),
    ).resolves.toEqual([{ id: 3 }]);
  });

  it('gives up after repeated failures', async () => {
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).startsWith('https://id.twitch.tv') ? tokenResponse() : json({}, 500),
    );
    await expect(
      client(fetch as typeof globalThis.fetch).query('games', '', schema),
    ).rejects.toBeInstanceOf(IgdbError);
  });

  it('explains bad credentials', async () => {
    const fetch = vi.fn(async () => json({ message: 'invalid client' }, 400));
    await expect(
      client(fetch as typeof globalThis.fetch).query('games', '', schema),
    ).rejects.toThrow(/Check IGDB_CLIENT_ID and IGDB_CLIENT_SECRET/);
  });

  it('refuses data in an unexpected shape', async () => {
    const fetch = vi.fn(async (url: string | URL | Request) =>
      String(url).startsWith('https://id.twitch.tv')
        ? tokenResponse()
        : json([{ id: 'not a number' }]),
    );
    await expect(
      client(fetch as typeof globalThis.fetch).query('games', '', schema),
    ).rejects.toThrow(/unexpected shape at 0.id/);
  });
});

describe('mapIgdbGame', () => {
  it('takes the largest numbers across platforms and the Steam ID', () => {
    const mapped = mapIgdbGame(
      {
        id: 115,
        name: 'League of Legends',
        slug: 'league-of-legends',
        first_release_date: 1256860800,
        cover: { image_id: 'co49wj' },
        alternative_names: [
          { name: 'LoL' },
          { name: 'League of Legends' },
          { name: 'LOL' },
          { name: '!!' },
        ],
        multiplayer_modes: [{ onlinemax: 10 }, { onlinemax: 6, onlinecoopmax: 0 }],
        external_games: [
          { uid: '440', external_game_source: 5 },
          { uid: '1234', external_game_source: 1 },
        ],
        updated_at: 1700000000,
      },
      1,
    );
    expect(mapped).toMatchObject({
      igdbId: 115,
      searchName: 'league of legends',
      coverImageId: 'co49wj',
      releaseYear: 2009,
      steamAppId: 1234,
      onlineMax: 10,
      coopMax: null,
      aliases: ['LOL'],
      estimate: { partySize: null, sizeSource: 'estimated' },
    });
  });

  it('copes with a game that has almost no data', () => {
    expect(mapIgdbGame({ id: 1, name: 'Bare' }, null)).toMatchObject({
      slug: null,
      coverImageId: null,
      releaseYear: null,
      steamAppId: null,
      aliases: [],
      estimate: { partySize: null },
    });
  });
});

describe('matchIds', () => {
  const wanted = [
    { label: 'Multiplayer', pattern: /^multiplayer$/, required: true },
    { label: 'MMO', pattern: /\bmmo\b|massively multiplayer/, required: false },
    { label: 'Battle Royale', pattern: /^battle royale$/, required: false },
  ];

  it('matches names loosely and warns about optional ones that are missing', () => {
    const warnings: string[] = [];
    const ids = matchIds(
      [
        { id: 2, name: 'Multiplayer' },
        { id: 5, name: 'Massively Multiplayer Online (MMO)' },
      ],
      wanted,
      'game mode',
      warnings,
    );
    expect(ids).toEqual([2, 5]);
    expect(warnings).toEqual(['IGDB lists no game mode "Battle Royale"; those games are skipped.']);
  });

  it('stops when a required name is missing', () => {
    expect(() => matchIds([{ id: 9, name: 'Single player' }], wanted, 'game mode', [])).toThrow(
      /no longer lists the game mode "Multiplayer"/,
    );
  });
});
