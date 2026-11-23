import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  game,
  unmatchedActivityName,
  userGame,
  userProfile,
  userRelation,
} from '../../src/db/schema/index.js';
import { ActivityMatcher, UnmatchedNames } from '../../src/domain/catalog/activity-match.js';
import { applyCurated, validateCurated } from '../../src/domain/catalog/curated.js';
import { addServerGame, getGameView, removeServerGame } from '../../src/domain/catalog/games.js';
import { searchGames } from '../../src/domain/catalog/search.js';
import { eligibleAmong } from '../../src/domain/players/audience.js';
import type { LiveFacts } from '../../src/domain/players/eligibility.js';
import {
  addGames,
  listGameIds,
  listGames,
  MAX_LIST_GAMES,
  playersOf,
  removeGames,
  searchListedGames,
} from '../../src/domain/players/game-list.js';
import { deleteUserData, exportUserData } from '../../src/domain/players/privacy.js';
import {
  getProfile,
  isGuildMuted,
  listMutedGuilds,
  muteGuild,
  setPause,
  unmuteGuilds,
  updateProfile,
} from '../../src/domain/players/profile.js';
import {
  excludedAmong,
  listRelations,
  MAX_RELATIONS,
  relationBetween,
  relationGraph,
  removeRelations,
  setRelation,
} from '../../src/domain/players/relations.js';
import { UserFacingError } from '../../src/errors.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

const GUILD_A = '1111111111111111111';
const GUILD_B = '2222222222222222222';
const id = (n: number) => String(500000000000000000n + BigInt(n));
const ALICE = id(1);
const BOB = id(2);
const CAROL = id(3);

const curated = validateCurated(
  readFileSync(new URL('../../data/catalog/curated.csv', import.meta.url), 'utf8'),
).games;

let database: TestDatabase;
const db = () => database.db;

async function gameId(name: string): Promise<number> {
  const [row] = await db().select({ id: game.id }).from(game).where(eq(game.name, name));
  if (!row) throw new Error(`${name} missing`);
  return row.id;
}

beforeAll(async () => {
  database = await createTestDatabase();
  await applyCurated(database.db, curated);
});
afterAll(() => database.drop());

describe('profiles', () => {
  it('are created with the planned defaults on first use', async () => {
    const profile = await getProfile(db(), ALICE);
    expect(profile).toMatchObject({
      onlineScope: 'everyone',
      idleScope: 'friends',
      whilePlaying: 'never',
      delivery: 'server_default',
      autoAddPlayed: false,
      pausedUntil: null,
    });
    expect((await getProfile(db(), ALICE)).createdAt).toEqual(profile.createdAt);
  });

  it('save settings and refuse unknown values', async () => {
    const updated = await updateProfile(db(), ALICE, { idleScope: 'everyone', delivery: 'dm' });
    expect(updated.idleScope).toBe('everyone');
    expect(updated.delivery).toBe('dm');
    await expect(updateProfile(db(), ALICE, { idleScope: 'all' })).rejects.toBeInstanceOf(
      UserFacingError,
    );
    await updateProfile(db(), ALICE, { idleScope: 'friends', delivery: 'server_default' });
  });

  it('pause for the offered lengths only, and resume', async () => {
    const now = new Date('2026-11-16T12:00:00Z');
    const paused = await setPause(db(), ALICE, 3, now);
    expect(paused.pausedUntil?.toISOString()).toBe('2026-11-16T15:00:00.000Z');
    await expect(setPause(db(), ALICE, 5)).rejects.toThrow(/1, 3, 8, 24 hours/);
    expect((await setPause(db(), ALICE, null)).pausedUntil).toBeNull();
  });

  it('mute and unmute servers', async () => {
    await muteGuild(db(), ALICE, GUILD_A);
    await muteGuild(db(), ALICE, GUILD_A);
    await muteGuild(db(), ALICE, GUILD_B);
    expect(await listMutedGuilds(db(), ALICE)).toEqual([GUILD_A, GUILD_B]);
    expect(await isGuildMuted(db(), ALICE, GUILD_A)).toBe(true);
    expect(await unmuteGuilds(db(), ALICE, [GUILD_A, GUILD_B])).toBe(2);
    expect(await isGuildMuted(db(), ALICE, GUILD_A)).toBe(false);
  });
});

describe('game lists', () => {
  it('add, list in pages and remove', async () => {
    const lol = await gameId('League of Legends');
    const valorant = await gameId('Valorant');
    const first = await addGames(db(), BOB, [lol, valorant, lol], []);
    expect(first.added.map((g) => g.name)).toEqual(['League of Legends', 'Valorant']);
    const again = await addGames(db(), BOB, [lol], []);
    expect(again).toMatchObject({ added: [], alreadyListed: 1 });

    const page = await listGames(db(), BOB);
    expect(page).toMatchObject({ total: 2, page: 0, pages: 1 });
    expect(page.games.map((g) => g.name)).toEqual(['League of Legends', 'Valorant']);
    expect((await searchListedGames(db(), BOB, 'valo')).map((g) => g.name)).toEqual(['Valorant']);

    expect(await removeGames(db(), BOB, [valorant, 999_999])).toEqual(['Valorant']);
    expect([...(await listGameIds(db(), BOB))]).toEqual([lol]);
  });

  it('page in 25s and clamp a page that no longer exists', async () => {
    const ids = (await db().select({ id: game.id }).from(game).limit(60)).map((r) => r.id);
    await addGames(db(), CAROL, ids, []);
    const second = await listGames(db(), CAROL, 1);
    expect(second).toMatchObject({ total: 60, page: 1, pages: 3 });
    expect(second.games).toHaveLength(25);
    expect((await listGames(db(), CAROL, 99)).page).toBe(2);
    expect((await listGames(db(), CAROL, 99)).games).toHaveLength(10);
    await removeGames(db(), CAROL, ids);
  });

  it(`stop at ${MAX_LIST_GAMES} games without adding part of a request`, async () => {
    const user = id(10);
    for (let i = 0; i < MAX_LIST_GAMES - 1; i += 1) {
      await db()
        .insert(game)
        .values({ name: `Filler ${i}`, searchName: `filler ${i}` });
    }
    const fillers = (
      await db()
        .select({ id: game.id })
        .from(game)
        .where(sql`${game.name} LIKE 'Filler %'`)
    ).map((r) => r.id);
    await addGames(db(), user, fillers, []);
    const [x, y] = [await gameId('Valorant'), await gameId('Dota 2')];
    await expect(addGames(db(), user, [x, y], [])).rejects.toThrow(/only 1 more fit/);
    expect((await listGames(db(), user)).total).toBe(MAX_LIST_GAMES - 1);
    await addGames(db(), user, [x], []);
    await expect(addGames(db(), user, [y], [])).rejects.toThrow(/full at 200/);
  });

  it("keep a server's own games to that server's members", async () => {
    const own = await addServerGame(db(), GUILD_A, { name: 'WoW Ascension', size: 7 });
    expect((await addGames(db(), id(20), [own.id], [])).notVisible).toBe(1);
    expect((await addGames(db(), id(20), [own.id], [GUILD_B])).notVisible).toBe(1);
    expect((await addGames(db(), id(20), [own.id], [GUILD_B, GUILD_A])).added).toHaveLength(1);

    // A DM search covers every server the person shares with the bot.
    expect((await searchGames(db(), 'ascension', [GUILD_A, GUILD_B]))[0]?.name).toBe(
      'WoW Ascension',
    );
    expect(await searchGames(db(), 'ascension', [GUILD_B])).toEqual([]);
    expect(await searchGames(db(), 'ascension', [])).toEqual([]);

    // Removing the game takes it off every list.
    const view = await getGameView(db(), own.id, GUILD_A);
    if (!view) throw new Error('view missing');
    await removeServerGame(db(), GUILD_A, view);
    expect((await listGames(db(), id(20))).total).toBe(0);
  });

  it('find who plays a game among a set of people', async () => {
    const lol = await gameId('League of Legends');
    expect([...(await playersOf(db(), lol, [BOB, CAROL, ALICE]))]).toEqual([BOB]);
    expect(await playersOf(db(), lol, [])).toEqual(new Set());
  });
});

describe('ignore and block', () => {
  it('set, replace and remove entries', async () => {
    expect(await setRelation(db(), ALICE, BOB, 'ignore')).toBe(true);
    expect(await setRelation(db(), ALICE, BOB, 'ignore')).toBe(false);
    expect(await setRelation(db(), ALICE, BOB, 'block')).toBe(true);
    expect(await listRelations(db(), ALICE)).toMatchObject([{ targetId: BOB, kind: 'block' }]);
    expect(await listRelations(db(), ALICE, 'ignore')).toEqual([]);
    await expect(setRelation(db(), ALICE, ALICE, 'block')).rejects.toThrow(/yourself/);
    expect(await removeRelations(db(), ALICE, [BOB], 'ignore')).toBe(0);
    expect(await removeRelations(db(), ALICE, [BOB])).toBe(1);
  });

  it('work in both directions, whoever set them', async () => {
    await setRelation(db(), ALICE, BOB, 'ignore');
    await setRelation(db(), CAROL, ALICE, 'block');
    expect(await relationBetween(db(), ALICE, BOB)).toBe('ignore');
    expect(await relationBetween(db(), BOB, ALICE)).toBe('ignore');
    expect(await relationBetween(db(), ALICE, CAROL)).toBe('block');
    expect(await relationBetween(db(), BOB, CAROL)).toBe('none');

    const excluded = await excludedAmong(db(), ALICE, [BOB, CAROL, id(99)]);
    expect(Object.fromEntries(excluded)).toEqual({ [BOB]: 'ignore', [CAROL]: 'block' });
    expect(Object.fromEntries(await excludedAmong(db(), BOB, [ALICE, CAROL]))).toEqual({
      [ALICE]: 'ignore',
    });

    const graph = await relationGraph(db(), [ALICE, BOB, CAROL]);
    expect(graph.conflict(BOB, ALICE)).toBe(true);
    expect(graph.between(ALICE, CAROL)).toBe('block');
    expect(graph.conflict(BOB, CAROL)).toBe(false);
  });

  it('show people only their own entries', async () => {
    expect((await listRelations(db(), BOB)).length).toBe(0);
    expect((await listRelations(db(), CAROL)).map((r) => r.targetId)).toEqual([ALICE]);
  });

  it(`stop at ${MAX_RELATIONS} entries`, async () => {
    const user = id(30);
    await db()
      .insert(userRelation)
      .values(
        Array.from({ length: MAX_RELATIONS }, (_, i) => ({
          userId: user,
          targetId: id(10_000 + i),
          kind: 'ignore' as const,
        })),
      );
    await expect(setRelation(db(), user, id(9_999), 'ignore')).rejects.toThrow(/1000/);
    // Changing an existing entry is still allowed.
    expect(await setRelation(db(), user, id(10_000), 'block')).toBe(true);
  });
});

describe('eligibleAmong', () => {
  const online: LiveFacts = {
    status: 'online',
    busy: false,
    playingGameIds: [],
    hasNotPlayingRole: false,
  };

  it('applies lists, relations, mutes and settings from the database', async () => {
    const valorant = await gameId('Valorant');
    const host = id(40);
    const [plays, ignored, muted, nobody, noGame, roleHolder, blocker] = [
      id(41),
      id(42),
      id(43),
      id(44),
      id(45),
      id(46),
      id(47),
    ] as const;
    for (const user of [plays, ignored, muted, nobody, roleHolder, blocker]) {
      await addGames(db(), user, [valorant], []);
    }
    await setRelation(db(), host, ignored, 'ignore');
    await setRelation(db(), blocker, host, 'block');
    await muteGuild(db(), muted, GUILD_A);
    await updateProfile(db(), nobody, { onlineScope: 'nobody' });

    const live = new Map<string, LiveFacts>(
      [plays, ignored, muted, nobody, noGame, blocker].map((u) => [u, online]),
    );
    live.set(roleHolder, { ...online, hasNotPlayingRole: true });
    const verdicts = await eligibleAmong(
      db(),
      {
        guildId: GUILD_A,
        hostId: host,
        gameId: valorant,
        memberIds: new Set(),
        now: new Date(),
        isFriendOfHost: () => false,
        targetIds: null,
      },
      live,
    );
    const summary = Object.fromEntries(
      [...verdicts].map(([user, v]) => [user, v.notify ? 'notify' : v.reason]),
    );
    expect(summary).toEqual({
      [plays]: 'notify',
      [ignored]: 'relation',
      [muted]: 'server_muted',
      [nobody]: 'online_scope',
      [noGame]: 'game_not_listed',
      [roleHolder]: 'not_playing_role',
      [blocker]: 'relation',
    });
  });

  it('checks 5,000 candidates within the planned time', async () => {
    const lol = await gameId('League of Legends');
    const users = Array.from({ length: 5_000 }, (_, i) => id(100_000 + i));
    await db()
      .insert(userGame)
      .values(users.filter((_, i) => i % 2 === 0).map((userId) => ({ userId, gameId: lol })));
    await db()
      .insert(userProfile)
      .values(users.filter((_, i) => i % 3 === 0).map((userId) => ({ userId })));
    const live = new Map(users.map((u) => [u, online]));
    const request = {
      guildId: GUILD_A,
      hostId: id(40),
      gameId: lol,
      memberIds: new Set<string>(),
      now: new Date(),
      isFriendOfHost: () => false,
      targetIds: null,
    };
    await eligibleAmong(db(), request, live); // warm up the connection pool and plans
    const times: number[] = [];
    let notified = 0;
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const verdicts = await eligibleAmong(db(), request, live);
      times.push(performance.now() - started);
      notified = [...verdicts.values()].filter((v) => v.notify).length;
    }
    expect(notified).toBe(2_500);
    const median = times.sort((a, b) => a - b)[2] ?? Infinity;
    // 100 ms on a developer machine; CI runners are about 2.5 times slower.
    expect(median).toBeLessThan(process.env.CI ? 250 : 100);
  });
});

describe('activity matching', () => {
  it('matches Discord spellings to catalog games by name or alias', async () => {
    const matcher = new ActivityMatcher(db());
    expect(await matcher.match('VALORANT')).toBe(await gameId('Valorant'));
    expect(await matcher.match('Overwatch® 2')).toBe(await gameId('Overwatch 2'));
    expect(await matcher.match('Counter-Strike 2')).toBe(await gameId('Counter-Strike 2'));
    expect(await matcher.match('csgo')).toBe(await gameId('Counter-Strike 2'));
    expect(await matcher.match('Some Indie Game Nobody Knows')).toBeNull();
    expect(await matcher.match('   ')).toBeNull();
  });

  it('prefers the more popular game when two share a name, and caches results', async () => {
    await db().insert(game).values({ name: 'Twin Name', searchName: 'twin name', popularity: 0.1 });
    await db().insert(game).values({ name: 'Twin Name', searchName: 'twin name', popularity: 0.9 });
    const [, popular] = await db()
      .select({ id: game.id })
      .from(game)
      .where(eq(game.name, 'Twin Name'))
      .orderBy(game.popularity);
    let clock = 0;
    const matcher = new ActivityMatcher(db(), { ttlMs: 1_000, now: () => clock });
    expect(await matcher.match('twin name')).toBe(popular?.id);
    await db().delete(game).where(eq(game.name, 'Twin Name'));
    expect(await matcher.match('TWIN NAME')).toBe(popular?.id); // cached
    clock = 2_000;
    expect(await matcher.match('twin name')).toBeNull(); // expired, looked up again
  });

  it('counts unmatched names without anyone attached', async () => {
    const names = new UnmatchedNames();
    names.note('Some Indie Game');
    names.note('SOME INDIE GAME');
    names.note('Other Game');
    expect(await names.flush(db())).toBe(2);
    names.note('Some Indie Game');
    await names.flush(db());
    expect(await names.flush(db())).toBe(0);
    const rows = await db()
      .select()
      .from(unmatchedActivityName)
      .orderBy(unmatchedActivityName.searchName);
    expect(rows.map((r) => [r.searchName, r.seenCount])).toEqual([
      ['other game', 1],
      ['some indie game', 3],
    ]);
    expect(Object.keys(rows[0] ?? {})).not.toContain('userId');
  });
});

describe('privacy', () => {
  it("exports a person's own data and nothing others set about them", async () => {
    const user = id(60);
    await addGames(db(), user, [await gameId('Valorant')], []);
    await setRelation(db(), user, id(61), 'ignore');
    await setRelation(db(), user, id(62), 'block');
    await setRelation(db(), id(63), user, 'block'); // someone else's block of this person
    await muteGuild(db(), user, GUILD_A);

    const data = await exportUserData(db(), user);
    expect(data.userId).toBe(user);
    expect(data.games.map((g) => g.name)).toEqual(['Valorant']);
    expect(data.ignored.map((r) => r.userId)).toEqual([id(61)]);
    expect(data.blocked.map((r) => r.userId)).toEqual([id(62)]);
    expect(data.mutedServers).toEqual([GUILD_A]);
    expect(JSON.stringify(data)).not.toContain(id(63));
  });

  it('deletes everything a person set, keeping only blocks others set against them', async () => {
    const user = id(60);
    const result = await deleteUserData(db(), user);
    expect(result).toEqual({ profile: 1, games: 1, relations: 2, mutes: 1, lobbies: 0 });

    const leftovers = await db().execute<{ n: number }>(sql`
      SELECT (SELECT count(*) FROM user_profile WHERE user_id = ${user})
           + (SELECT count(*) FROM user_game WHERE user_id = ${user})
           + (SELECT count(*) FROM user_relation WHERE user_id = ${user})
           + (SELECT count(*) FROM user_guild_mute WHERE user_id = ${user}) AS n`);
    expect(Number(leftovers.rows[0]?.n)).toBe(0);
    expect(await relationBetween(db(), id(63), user)).toBe('block');

    const empty = await exportUserData(db(), user);
    expect(empty).toMatchObject({
      profile: null,
      games: [],
      ignored: [],
      blocked: [],
      mutedServers: [],
    });
  });
});
