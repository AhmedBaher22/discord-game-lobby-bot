import { describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import type { Client, Guild, Presence } from 'discord.js';
import {
  activitySignature,
  ActivityKind,
  summarizeActivities,
} from '../../src/domain/players/presence.js';
import { MemberLoader } from '../../src/discord/players/members.js';
import { liveFactsFor, readLive, viewPresence } from '../../src/discord/players/live.js';
import { PlayerRuntime } from '../../src/discord/players/runtime.js';
import { createPresenceHandler } from '../../src/discord/players/presence-events.js';
import type { Db } from '../../src/db/client.js';
import type { ActivityMatcher } from '../../src/domain/catalog/activity-match.js';

const silent = pino({ level: 'silent' });

describe('summarizeActivities', () => {
  it('treats playing, streaming and competing as busy', () => {
    for (const type of [ActivityKind.Playing, ActivityKind.Streaming, ActivityKind.Competing]) {
      expect(summarizeActivities([{ type, name: 'x' }]).busy).toBe(true);
    }
    for (const type of [ActivityKind.Listening, ActivityKind.Watching, ActivityKind.Custom]) {
      expect(summarizeActivities([{ type, name: 'x' }]).busy).toBe(false);
    }
  });

  it('takes game names from playing and competing only', () => {
    expect(
      summarizeActivities([
        { type: ActivityKind.Playing, name: 'VALORANT' },
        { type: ActivityKind.Streaming, name: 'Twitch' },
        { type: ActivityKind.Listening, name: 'Spotify' },
        { type: ActivityKind.Competing, name: 'Rocket League' },
        { type: ActivityKind.Playing, name: 'VALORANT' },
        { type: ActivityKind.Playing, name: '  ' },
      ]).gameNames,
    ).toEqual(['VALORANT', 'Rocket League']);
  });

  it('gives the same signature regardless of order', () => {
    const a = summarizeActivities([
      { type: 0, name: 'A' },
      { type: 0, name: 'B' },
    ]);
    const b = summarizeActivities([
      { type: 0, name: 'B' },
      { type: 0, name: 'A' },
    ]);
    expect(activitySignature(a)).toBe(activitySignature(b));
    expect(activitySignature(a)).not.toBe(activitySignature(summarizeActivities([])));
  });
});

function presence(
  userId: string,
  status: string,
  activities: Array<{ type: number; name: string }>,
) {
  return { userId, status, activities, user: { bot: false } } as unknown as Presence;
}

describe('viewPresence and readLive', () => {
  it('treats a missing presence and unknown statuses as offline', () => {
    expect(viewPresence(undefined).status).toBe('offline');
    expect(viewPresence(presence('1', 'invisible', [])).status).toBe('offline');
    expect(viewPresence(presence('1', 'dnd', [])).status).toBe('dnd');
  });

  it('finds a presence in any shared server, preferring the given one', () => {
    const cache = (entries: Array<[string, Presence]>) => ({
      presences: { cache: new Map(entries) },
    });
    const here = cache([]) as unknown as Guild;
    const other = cache([['5', presence('5', 'idle', [{ type: 0, name: 'Dota 2' }])]]);
    const client = { guilds: { cache: new Map([['g', other]]) } } as unknown as Client;
    const live = readLive(client, '5', here);
    expect(live.status).toBe('idle');
    expect(live.summary.gameNames).toEqual(['Dota 2']);
    expect(readLive(client, '6').status).toBe('offline');
  });
});

describe('liveFactsFor', () => {
  const matcher = {
    matchAll: async () => ({ matched: [3], unmatched: [] }),
  } as unknown as ActivityMatcher;
  const guild = (roles: string[]) =>
    ({
      presences: { cache: new Map([['7', presence('7', 'online', [{ type: 0, name: 'x' }])]]) },
      members: { cache: new Map([['7', { roles: { cache: new Set(roles) } }]]) },
    }) as unknown as Guild;

  it('reads status, games and the role', async () => {
    expect(await liveFactsFor(guild(['r']), '7', matcher, 'r', true)).toEqual({
      status: 'online',
      busy: true,
      playingGameIds: [3],
      hasNotPlayingRole: true,
    });
    expect((await liveFactsFor(guild([]), '7', matcher, 'r', true)).hasNotPlayingRole).toBe(false);
  });

  it('holds back anyone whose server or membership is not known yet', async () => {
    expect((await liveFactsFor(guild([]), '7', matcher, null, false)).hasNotPlayingRole).toBe(true);
    expect((await liveFactsFor(guild([]), '8', matcher, null, true)).hasNotPlayingRole).toBe(true);
  });
});

describe('PlayerRuntime', () => {
  it('reports only changes in what someone plays', () => {
    const runtime = new PlayerRuntime({} as Db);
    expect(runtime.noteSignature('1', 'a')).toBe(true);
    expect(runtime.noteSignature('1', 'a')).toBe(false);
    expect(runtime.noteSignature('1', 'b')).toBe(true);
    runtime.forget('1');
    expect(runtime.noteSignature('1', 'b')).toBe(true);
  });
});

describe('presence handler', () => {
  function setup(autoAdd: boolean, matched: number[], unmatched: string[] = []) {
    const runtime = new PlayerRuntime({} as Db);
    const matchAll = vi.fn(async () => ({ matched, unmatched }));
    Object.defineProperty(runtime, 'matcher', { value: { matchAll } });
    if (autoAdd) runtime.setAutoAdd('1', true);
    const inserted: unknown[] = [];
    const handler = createPresenceHandler({ db: {} as Db, logger: silent, players: runtime });
    return { runtime, handler, matchAll, inserted };
  }

  it('looks each change up once, and counts unknown names', async () => {
    const { runtime, handler, matchAll } = setup(false, [], ['Some Indie Game']);
    const update = presence('1', 'online', [{ type: 0, name: 'Some Indie Game' }]);
    await handler(update);
    await handler(update); // the same update from a second shared server
    expect(matchAll).toHaveBeenCalledTimes(1);
    expect(runtime.unmatched.size).toBe(1);
  });

  it('does nothing for bots, offline people and non-games', async () => {
    const { handler, matchAll } = setup(true, [1]);
    await handler({
      ...presence('1', 'online', [{ type: 0, name: 'x' }]),
      user: { bot: true },
    } as unknown as Presence);
    await handler(presence('1', 'offline', []));
    await handler(presence('1', 'online', [{ type: 2, name: 'Spotify' }]));
    expect(matchAll).not.toHaveBeenCalled();
  });
});

describe('MemberLoader', () => {
  it('loads servers one at a time and waits as long as Discord asks', async () => {
    const runtime = new PlayerRuntime({} as Db);
    const sleep = vi.fn(async () => undefined);
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1)
        throw Object.assign(new Error('rate limited'), { data: { retry_after: 12.5 } });
      return new Map([['1', {}]]);
    });
    const guild = { id: 'g1', members: { fetch } };
    const client = { guilds: { cache: new Map([['g1', guild]]) } } as unknown as Client;
    const loader = new MemberLoader(client, runtime, silent, { sleep });
    loader.enqueue(['g1', 'g1']);
    await vi.waitFor(() => expect(runtime.membersLoaded.has('g1')).toBe(true));
    expect(sleep).toHaveBeenCalledWith(12_500);
    expect(fetch).toHaveBeenCalledTimes(2);
    loader.forget('g1');
    expect(runtime.membersLoaded.has('g1')).toBe(false);
  });

  it('gives up after a few attempts without marking the server loaded', async () => {
    const runtime = new PlayerRuntime({} as Db);
    const fetch = vi.fn(async () => Promise.reject(new Error('timeout')));
    const client = {
      guilds: { cache: new Map([['g2', { id: 'g2', members: { fetch } }]]) },
    } as unknown as Client;
    const loader = new MemberLoader(client, runtime, silent, { sleep: async () => undefined });
    loader.enqueue(['g2']);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
    expect(runtime.membersLoaded.has('g2')).toBe(false);
  });
});
