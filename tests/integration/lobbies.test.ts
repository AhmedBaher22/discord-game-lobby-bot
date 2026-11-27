import { readFileSync } from 'node:fs';
import {
  ChannelType,
  DiscordAPIError,
  OverwriteType,
  RESTJSONErrorCodes,
  Routes,
} from 'discord.js';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { game, lobby, lobbyMember, tempChannel } from '../../src/db/schema/index.js';
import { applyCurated, validateCurated } from '../../src/domain/catalog/curated.js';
import { addServerGame } from '../../src/domain/catalog/games.js';
import { addCategory, updateGuildSettings } from '../../src/domain/guild-settings/service.js';
import {
  getTempChannel,
  recordTempChannel,
  setOccupants,
} from '../../src/domain/lobbies/channels.js';
import {
  cancelLobby,
  expireLobby,
  getLobbyView,
  joinLobby,
  leaveLobby,
  lobbiesOwedChannels,
  openLobby,
  overdueLobbies,
  pruneClosedLobbies,
  removeFromOpenLobbies,
  setPostMessage,
  startNow,
} from '../../src/domain/lobbies/service.js';
import { setRelation } from '../../src/domain/players/relations.js';
import { deleteUserData, exportUserData } from '../../src/domain/players/privacy.js';
import { UserFacingError } from '../../src/errors.js';
import {
  addLobbyVoice,
  openLobbyChannels,
  type LobbyJobDeps,
} from '../../src/discord/lobbies/channels.js';
import { checkChannel, sweepLobbies } from '../../src/discord/lobbies/jobs.js';
import { createTestDatabase, silentLogger, type TestDatabase } from './helpers.js';

const GUILD = '1111111111111111111';
const BOT = '9999999999999999999';
const CAT_A = '2000000000000000001';
const CAT_B = '2000000000000000002';
const user = (n: number) => String(500000000000000000n + BigInt(n));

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

let nextLobbyHost = 1_000;
async function newLobby(size = 5, over: Partial<Parameters<typeof openLobby>[1]> = {}) {
  nextLobbyHost += 1;
  const opened = await openLobby(db(), {
    guildId: GUILD,
    hostId: user(nextLobbyHost),
    gameId: await gameId('League of Legends'),
    modeId: null,
    size,
    note: null,
    postChannelId: '3000000000000000001',
    expiryMinutes: 30,
    ...over,
  });
  await setPostMessage(db(), opened.id, '3100000000000000001');
  return opened;
}

beforeAll(async () => {
  database = await createTestDatabase();
  await applyCurated(database.db, curated);
  await updateGuildSettings(database.db, GUILD, { emptyVcTtlMin: 10 });
  await addCategory(database.db, GUILD, { kind: 'lobby', categoryId: CAT_A, label: 'Lobbies' });
  await addCategory(database.db, GUILD, { kind: 'lobby', categoryId: CAT_B, label: 'More' });
});
afterAll(() => database.drop());

describe('opening and joining', () => {
  it('opens with the host as the first member and refuses a second open lobby', async () => {
    const opened = await newLobby(5);
    const view = await getLobbyView(db(), opened.id);
    expect(view?.members.map((m) => m.userId)).toEqual([opened.hostId]);
    expect(view?.lobby.expiresAt.getTime()).toBe(opened.createdAt.getTime() + 30 * 60_000);
    await expect(newLobby(5, { hostId: opened.hostId })).rejects.toThrow(
      /already in an open lobby/,
    );
  });

  it('never oversells: 20 people clicking at once on 5 places', async () => {
    const opened = await newLobby(5);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => joinLobby(db(), opened.id, user(2_000 + i))),
    );
    const ok = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<
      Awaited<ReturnType<typeof joinLobby>>
    >[];
    expect(ok).toHaveLength(4);
    expect(ok.filter((r) => r.value.filled)).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(UserFacingError);
    }
    const view = await getLobbyView(db(), opened.id);
    expect(view?.members).toHaveLength(5);
    expect(view?.lobby.status).toBe('filled');
  });

  it('keeps one person to one open lobby per server, even clicking two at once', async () => {
    const [x, y] = [await newLobby(5), await newLobby(5)];
    const someone = user(3_000);
    const both = await Promise.allSettled([
      joinLobby(db(), x.id, someone),
      joinLobby(db(), y.id, someone),
    ]);
    expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(joinLobby(db(), x.id, someone)).rejects.toThrow();
  });

  it('refuses a block with any member, either way, with a neutral message; ignore is fine', async () => {
    const opened = await newLobby(5);
    const member = user(3_100);
    await joinLobby(db(), opened.id, member);
    const blocker = user(3_101);
    await setRelation(db(), blocker, member, 'block');
    await expect(joinLobby(db(), opened.id, blocker)).rejects.toThrow("You can't join this lobby.");
    const blocked = user(3_102);
    await setRelation(db(), opened.hostId, blocked, 'block');
    await expect(joinLobby(db(), opened.id, blocked)).rejects.toThrow("You can't join this lobby.");
    const ignorer = user(3_103);
    await setRelation(db(), ignorer, opened.hostId, 'ignore');
    await expect(joinLobby(db(), opened.id, ignorer)).resolves.toMatchObject({ filled: false });
  });
});

describe('leaving, starting, cancelling, expiring', () => {
  it('hands over when the host leaves, and cancels when everyone has', async () => {
    const opened = await newLobby(4);
    const second = user(4_000);
    await joinLobby(db(), opened.id, second);
    const left = await leaveLobby(db(), opened.id, opened.hostId);
    expect(left.newHostId).toBe(second);
    expect(left.view.lobby.hostId).toBe(second);
    const last = await leaveLobby(db(), opened.id, second);
    expect(last.cancelled).toBe(true);
    expect(last.view.lobby.status).toBe('cancelled');
  });

  it('lets only the host start early, with two or more players', async () => {
    const opened = await newLobby(5);
    await expect(
      startNow(db(), opened.id, { actorId: opened.hostId, isAdmin: false }),
    ).rejects.toThrow(/one more player/);
    const other = user(4_100);
    await joinLobby(db(), opened.id, other);
    await expect(startNow(db(), opened.id, { actorId: other, isAdmin: false })).rejects.toThrow(
      /Only the host/,
    );
    const view = await startNow(db(), opened.id, { actorId: opened.hostId, isAdmin: false });
    expect(view.lobby.status).toBe('started');
  });

  it('lets the host or an admin cancel', async () => {
    const opened = await newLobby(5);
    await expect(
      cancelLobby(db(), opened.id, { actorId: user(4_200), isAdmin: false }),
    ).rejects.toThrow(/Only the host/);
    const view = await cancelLobby(db(), opened.id, { actorId: user(4_200), isAdmin: true });
    expect(view.lobby.status).toBe('cancelled');
  });

  it('expires only after its time', async () => {
    const opened = await newLobby(5);
    expect(
      await expireLobby(db(), opened.id, new Date(opened.expiresAt.getTime() - 1)),
    ).toBeUndefined();
    expect(await overdueLobbies(db(), opened.expiresAt)).toContain(opened.id);
    const view = await expireLobby(db(), opened.id, opened.expiresAt);
    expect(view?.lobby.status).toBe('expired');
  });

  it('takes someone who left the server out of open lobbies', async () => {
    const opened = await newLobby(5);
    const goner = user(4_300);
    await joinLobby(db(), opened.id, goner);
    const changed = await removeFromOpenLobbies(db(), GUILD, goner);
    expect(changed.map((c) => c.view.lobby.id)).toEqual([opened.id]);
    expect((await getLobbyView(db(), opened.id))?.members.map((m) => m.userId)).toEqual([
      opened.hostId,
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// A small stand-in for Discord's REST API

type FakeChannel = {
  id: string;
  type: number;
  name: string;
  parent_id?: string | null;
  permission_overwrites?: Array<{ id: string; type: number; allow: string; deny: string }>;
  user_limit?: number;
};

const apiError = (code: number, status = 403) =>
  new DiscordAPIError({ code, message: `error ${code}` }, code, status, 'POST', '/x', {});

class FakeDiscord {
  channels: FakeChannel[] = [];
  messages: Array<{ channelId: string; body: Record<string, unknown> }> = [];
  edits: string[] = [];
  deleted: string[] = [];
  refuseCategories = new Set<string>();
  closedDms = new Set<string>();
  serverFull = false;
  private nextId = 7_000_000_000_000_000_000n;

  reset() {
    this.channels = [
      { id: CAT_A, type: ChannelType.GuildCategory, name: 'Lobbies' },
      { id: CAT_B, type: ChannelType.GuildCategory, name: 'More' },
    ];
    this.messages = [];
    this.edits = [];
    this.deleted = [];
    this.refuseCategories.clear();
    this.closedDms.clear();
    this.serverFull = false;
  }

  async get(route: string) {
    if (route === Routes.guildChannels(GUILD)) return this.channels;
    if (route === Routes.guild(GUILD)) return { name: 'Test Server' };
    throw new Error(`Unexpected GET ${route}`);
  }

  async post(route: string, { body }: { body: Record<string, unknown> }) {
    if (route === Routes.guildChannels(GUILD)) {
      if (this.serverFull)
        throw apiError(RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached, 400);
      if (this.refuseCategories.has(String(body.parent_id))) {
        throw apiError(RESTJSONErrorCodes.MissingPermissions);
      }
      this.nextId += 1n;
      const created = { id: String(this.nextId), ...body } as FakeChannel;
      this.channels.push(created);
      return created;
    }
    if (route === Routes.userChannels()) return { id: `dm-${String(body.recipient_id)}` };
    const dm = /^\/channels\/dm-(\d+)\/messages$/.exec(route);
    if (dm && this.closedDms.has(dm[1] ?? '')) {
      throw apiError(RESTJSONErrorCodes.CannotSendMessagesToThisUser);
    }
    const channelId = /^\/channels\/([^/]+)\/messages$/.exec(route)?.[1];
    if (channelId) {
      this.messages.push({ channelId, body });
      return { id: '1' };
    }
    throw new Error(`Unexpected POST ${route}`);
  }

  async patch(route: string) {
    this.edits.push(route);
    return {};
  }

  async delete(route: string) {
    const id = route.split('/').at(-1) ?? '';
    const index = this.channels.findIndex((c) => c.id === id);
    if (index === -1) throw apiError(RESTJSONErrorCodes.UnknownChannel, 404);
    this.channels.splice(index, 1);
    this.deleted.push(id);
    return {};
  }
}

const discord = new FakeDiscord();
const jobs: Array<{ name: string; data: unknown; opts: { jobId?: string; delay?: number } }> = [];
let heartbeat = true;
const deps = (): LobbyJobDeps => ({
  rest: discord as unknown as LobbyJobDeps['rest'],
  db: db(),
  queue: {
    add: async (name: string, data: unknown, opts: { jobId?: string; delay?: number }) => {
      jobs.push({ name, data, opts });
      return { id: opts.jobId };
    },
  } as unknown as Queue,
  redis: { exists: async () => (heartbeat ? 1 : 0) } as unknown as Redis,
  botId: BOT,
  logger: silentLogger,
});

async function filledLobby(size = 2, name = 'League of Legends') {
  const opened = await newLobby(size, { gameId: await gameId(name) });
  for (let i = 1; i < size; i += 1)
    await joinLobby(db(), opened.id, user(6_000 + opened.id * 10 + i));
  return opened;
}

beforeEach(() => {
  discord.reset();
  jobs.length = 0;
  heartbeat = true;
});

describe('creating channels and delivering links', () => {
  it('creates one locked voice channel sized to the lobby, DMs everyone and redraws the post', async () => {
    const opened = await filledLobby(3);
    await openLobbyChannels(deps(), opened.id);
    const created = discord.channels.filter((c) => c.type === ChannelType.GuildVoice);
    expect(created).toHaveLength(1);
    const channel = created[0] as FakeChannel;
    expect(channel).toMatchObject({ name: 'League of Legends 1', parent_id: CAT_A, user_limit: 3 });
    const view = await getLobbyView(db(), opened.id);
    const memberIds = view?.members.map((m) => m.userId).sort();
    const overwriteMembers = channel.permission_overwrites
      ?.filter((o) => o.type === OverwriteType.Member && o.id !== BOT)
      .map((o) => o.id)
      .sort();
    expect(overwriteMembers).toEqual(memberIds);
    expect(view?.lobby.deliveredAt).not.toBeNull();
    expect(view?.channels.map((c) => c.channelId)).toEqual([channel.id]);
    expect(discord.messages.filter((m) => m.channelId.startsWith('dm-'))).toHaveLength(3);
    expect(discord.edits).toHaveLength(1);
    expect(jobs.map((j) => j.name)).toEqual(['channel.check']);
  });

  it('runs once: a second run makes no second channel and sends nothing', async () => {
    const opened = await filledLobby(2);
    await openLobbyChannels(deps(), opened.id);
    const before = discord.messages.length;
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.filter((c) => c.type === ChannelType.GuildVoice)).toHaveLength(1);
    expect(discord.messages.length).toBe(before);
  });

  it('adopts a channel made just before a crash instead of making another', async () => {
    const opened = await filledLobby(2);
    const view = await getLobbyView(db(), opened.id);
    discord.channels.push({
      id: '7100000000000000000',
      type: ChannelType.GuildVoice,
      name: 'League of Legends 4',
      parent_id: CAT_A,
      permission_overwrites: [
        { id: GUILD, type: OverwriteType.Role, allow: '0', deny: '1049600' },
        ...(view?.members ?? []).map((m) => ({
          id: m.userId,
          type: OverwriteType.Member,
          allow: '1049600',
          deny: '0',
        })),
        { id: BOT, type: OverwriteType.Member, allow: '1049616', deny: '0' },
      ],
    });
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.filter((c) => c.type === ChannelType.GuildVoice)).toHaveLength(1);
    expect((await getLobbyView(db(), opened.id))?.channels[0]?.channelId).toBe(
      '7100000000000000000',
    );
  });

  it('numbers channels past the ones already there', async () => {
    discord.channels.push({
      id: '7200000000000000000',
      type: ChannelType.GuildVoice,
      name: 'League of Legends 1',
    });
    const opened = await filledLobby(2);
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.at(-1)?.name).toBe('League of Legends 2');
  });

  it('moves to the next category when one refuses, and fails clearly when none work', async () => {
    discord.refuseCategories.add(CAT_A);
    const opened = await filledLobby(2);
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.at(-1)?.parent_id).toBe(CAT_B);

    discord.reset();
    discord.refuseCategories.add(CAT_A).add(CAT_B);
    const refused = await filledLobby(2);
    await openLobbyChannels(deps(), refused.id);
    const view = await getLobbyView(db(), refused.id);
    expect(view?.lobby.status).toBe('failed');
    expect(view?.lobby.failureReason).toMatch(/lacks permissions/);
    expect(discord.edits).toHaveLength(1);
  });

  it('skips a full category and fails on a full server', async () => {
    for (let i = 0; i < 50; i += 1) {
      discord.channels.push({
        id: `73${String(i).padStart(17, '0')}`,
        type: 2,
        name: `x${i}`,
        parent_id: CAT_A,
      });
    }
    const opened = await filledLobby(2);
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.at(-1)?.parent_id).toBe(CAT_B);

    discord.reset();
    discord.serverFull = true;
    const full = await filledLobby(2);
    await openLobbyChannels(deps(), full.id);
    expect((await getLobbyView(db(), full.id))?.lobby.failureReason).toMatch(/500 channels/);
  });

  it('mentions members whose DMs are closed in the lobby channel', async () => {
    const opened = await filledLobby(2);
    const view = await getLobbyView(db(), opened.id);
    const closed = view?.members[1]?.userId ?? '';
    discord.closedDms.add(closed);
    await openLobbyChannels(deps(), opened.id);
    const fallback = discord.messages.find((m) => m.channelId === '3000000000000000001');
    expect(String(fallback?.body.content)).toContain(`<@${closed}>`);
    expect(fallback?.body.allowed_mentions).toEqual({ users: [closed] });
  });

  it('gives in-game voice games a text channel instead, with an intro message', async () => {
    const voiceless = await addServerGame(db(), GUILD, {
      name: 'Sea Talkers',
      size: 4,
      ingameVoice: true,
    });
    const opened = await newLobby(2, { gameId: voiceless.id });
    await joinLobby(db(), opened.id, user(6_900));
    await openLobbyChannels(deps(), opened.id);
    const created = discord.channels.at(-1) as FakeChannel;
    expect(created).toMatchObject({ type: ChannelType.GuildText, name: 'sea-talkers-1' });
    expect(created.user_limit).toBeUndefined();
    expect(discord.messages.some((m) => m.channelId === created.id)).toBe(true);
    expect((await getTempChannel(db(), created.id))?.kind).toBe('text');
  });

  it('adds a voice channel to a text lobby on request, once', async () => {
    const opened = await newLobby(2, { gameId: await gameId('Valorant') });
    await joinLobby(db(), opened.id, user(6_950));
    await openLobbyChannels(deps(), opened.id);
    const text = discord.channels.at(-1) as FakeChannel;
    expect(text.type).toBe(ChannelType.GuildText);
    const intro = discord.messages.find((m) => m.channelId === text.id);
    expect(JSON.stringify(intro?.body.components)).toContain(`lobby:voice:${opened.id}`);

    await addLobbyVoice(deps(), opened.id);
    await addLobbyVoice(deps(), opened.id);
    const voices = discord.channels.filter((c) => c.type === ChannelType.GuildVoice);
    expect(voices).toHaveLength(1);
    expect(voices[0]).toMatchObject({ name: 'Valorant 1', user_limit: 2 });
    const view = await getLobbyView(db(), opened.id);
    expect(view?.channels.map((c) => c.kind).sort()).toEqual(['text', 'voice']);
    expect(
      discord.messages.some(
        (m) => m.channelId === text.id && String(m.body.content).includes(voices[0]?.id ?? '?'),
      ),
    ).toBe(true);
  });

  it('ignores lobbies that are not filled or started', async () => {
    const opened = await newLobby(5);
    await openLobbyChannels(deps(), opened.id);
    expect(discord.channels.filter((c) => c.type === ChannelType.GuildVoice)).toHaveLength(0);
  });
});

describe('deleting channels', () => {
  async function voiceChannel(id: string, minutesOld: number) {
    discord.channels.push({
      id,
      type: ChannelType.GuildVoice,
      name: 'Valorant 9',
      parent_id: CAT_A,
    });
    return recordTempChannel(db(), {
      channelId: id,
      guildId: GUILD,
      lobbyId: null,
      kind: 'voice',
      name: 'Valorant 9',
      now: new Date(Date.now() - minutesOld * 60_000),
    });
  }

  it('keeps an unused channel until the timer, then deletes it', async () => {
    await voiceChannel('7400000000000000001', 5);
    expect(await checkChannel(deps(), '7400000000000000001')).toBe('kept');
    expect(jobs.at(-1)?.name).toBe('channel.check');
    await voiceChannel('7400000000000000002', 11);
    expect(await checkChannel(deps(), '7400000000000000002')).toBe('deleted');
    expect(discord.deleted).toEqual(['7400000000000000002']);
    expect(await getTempChannel(db(), '7400000000000000002')).toBeUndefined();
  });

  it('never deletes with someone inside, and deletes 30 seconds after the last leave', async () => {
    await voiceChannel('7400000000000000003', 60);
    await setOccupants(db(), '7400000000000000003', 2);
    expect(await checkChannel(deps(), '7400000000000000003')).toBe('kept');
    const change = await setOccupants(
      db(),
      '7400000000000000003',
      0,
      new Date(Date.now() - 31_000),
    );
    expect(change?.becameEmpty).toBe(true);
    expect(await checkChannel(deps(), '7400000000000000003')).toBe('deleted');
  });

  it("redraws the lobby's post when its channel is deleted", async () => {
    const opened = await filledLobby(2);
    await openLobbyChannels(deps(), opened.id);
    const channelId = (await getLobbyView(db(), opened.id))?.channels[0]?.channelId ?? '';
    await db()
      .update(tempChannel)
      .set({ createdAt: new Date(Date.now() - 3_600_000) })
      .where(eq(tempChannel.channelId, channelId));
    const editsBefore = discord.edits.length;
    expect(await checkChannel(deps(), channelId)).toBe('deleted');
    expect(discord.edits.length).toBe(editsBefore + 1);
    expect((await getLobbyView(db(), opened.id))?.channels).toEqual([]);
  });

  it('waits while the bot process is not counting voice states', async () => {
    await voiceChannel('7400000000000000004', 60);
    heartbeat = false;
    expect(await checkChannel(deps(), '7400000000000000004')).toBe('waiting');
    expect(discord.deleted).toEqual([]);
  });

  it('forgets a channel an admin already deleted', async () => {
    await recordTempChannel(db(), {
      channelId: '7400000000000000005',
      guildId: GUILD,
      lobbyId: null,
      kind: 'voice',
      name: 'gone',
      now: new Date(Date.now() - 3_600_000),
    });
    expect(await checkChannel(deps(), '7400000000000000005')).toBe('deleted');
    expect(await getTempChannel(db(), '7400000000000000005')).toBeUndefined();
    expect(await checkChannel(deps(), '7400000000000000005')).toBe('gone');
  });
});

describe('the sweep', () => {
  it('expires overdue lobbies, retries owed channels and deletes overdue channels', async () => {
    const overdue = await newLobby(5);
    await db()
      .update(lobby)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(lobby.id, overdue.id));
    const owed = await filledLobby(2);
    await db()
      .update(lobby)
      .set({ closedAt: new Date(Date.now() - 120_000) })
      .where(eq(lobby.id, owed.id));
    expect(await lobbiesOwedChannels(db(), new Date(Date.now() - 60_000))).toContain(owed.id);
    discord.channels.push({ id: '7500000000000000001', type: 2, name: 'Old 1', parent_id: CAT_A });
    await recordTempChannel(db(), {
      channelId: '7500000000000000001',
      guildId: GUILD,
      lobbyId: null,
      kind: 'voice',
      name: 'Old 1',
      now: new Date(Date.now() - 3_600_000),
    });

    const report = await sweepLobbies(deps());
    expect(report.expired).toBeGreaterThanOrEqual(1);
    expect(report.retried).toBeGreaterThanOrEqual(1);
    expect(report.deleted).toBeGreaterThanOrEqual(1);
    expect((await getLobbyView(db(), overdue.id))?.lobby.status).toBe('expired');
    expect(jobs.some((j) => j.name === 'lobby.open-channels')).toBe(true);
    expect(discord.deleted).toContain('7500000000000000001');
  });

  it('removes closed lobbies after 30 days', async () => {
    const old = await newLobby(5);
    await db()
      .update(lobby)
      .set({ status: 'cancelled', closedAt: new Date(Date.now() - 31 * 86_400_000) })
      .where(eq(lobby.id, old.id));
    expect(await pruneClosedLobbies(db())).toBeGreaterThanOrEqual(1);
    expect(await getLobbyView(db(), old.id)).toBeUndefined();
    const [left] = await db().select().from(lobbyMember).where(eq(lobbyMember.lobbyId, old.id));
    expect(left).toBeUndefined();
  });
});

describe('privacy and lobbies', () => {
  it('exports lobbies someone was in and deletes their closed lobby history', async () => {
    const opened = await newLobby(2);
    const guest = user(8_000);
    await joinLobby(db(), opened.id, guest);
    const exported = await exportUserData(db(), opened.hostId);
    expect(exported.lobbies).toEqual([
      expect.objectContaining({
        id: opened.id,
        game: 'League of Legends',
        hosted: true,
        status: 'filled',
      }),
    ]);
    const result = await deleteUserData(db(), guest);
    expect(result.lobbies).toBe(1);
    expect((await exportUserData(db(), guest)).lobbies).toEqual([]);
    await deleteUserData(db(), opened.hostId);
    expect(await getLobbyView(db(), opened.id)).toBeUndefined();
    const rows = await db().select().from(tempChannel).where(eq(tempChannel.lobbyId, opened.id));
    expect(rows).toEqual([]);
  });
});
