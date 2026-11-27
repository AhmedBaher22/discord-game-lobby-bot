import { OverwriteType, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import type { Lobby, TempChannel } from '../../src/db/schema/index.js';
import {
  afterLeave,
  CATEGORY_CHANNEL_LIMIT,
  canStartNow,
  channelDecision,
  joinRefusal,
  JOIN_REFUSAL_TEXT,
  LAST_LEAVE_GRACE_MS,
  nextChannelName,
  usableCategories,
  type JoinFacts,
} from '../../src/domain/lobbies/rules.js';
import type { LobbyView } from '../../src/domain/lobbies/service.js';
import { lobbyChannelOverwrites } from '../../src/discord/lobbies/channels.js';
import { buildLobbyPost } from '../../src/discord/lobbies/post.js';
import { countComponents, PANEL_LIMITS } from '../../src/discord/players/panels.js';
import { parseCustomId } from '../../src/discord/router.js';

const ME = '100000000000000001';
const A = '100000000000000002';
const B = '100000000000000003';

describe('joinRefusal', () => {
  const facts = (over: Partial<JoinFacts> = {}): JoinFacts => ({
    status: 'open',
    size: 3,
    memberIds: [A],
    inOtherOpenLobby: false,
    blockedWithMember: false,
    ...over,
  });

  it('lets a free person into an open lobby with room', () => {
    expect(joinRefusal(ME, facts())).toBeNull();
  });

  it.each<[string, Partial<JoinFacts>, string]>([
    ['a closed lobby', { status: 'filled' }, 'not_open'],
    ['a member', { memberIds: [A, ME] }, 'already_member'],
    ['a full lobby', { memberIds: [A, B, '9'] }, 'full'],
    ['someone in another open lobby', { inOtherOpenLobby: true }, 'in_other_lobby'],
    ['a block with a member', { blockedWithMember: true }, 'blocked'],
  ])('refuses %s', (_label, over, expected) => {
    expect(joinRefusal(ME, facts(over))).toBe(expected);
  });

  it('reports a full lobby before anything about the person', () => {
    expect(
      joinRefusal(
        ME,
        facts({ memberIds: [A, B, '9'], blockedWithMember: true, inOtherOpenLobby: true }),
      ),
    ).toBe('full');
  });

  it('never reveals a block in its wording', () => {
    expect(JOIN_REFUSAL_TEXT.blocked).toBe("You can't join this lobby.");
    expect(JOIN_REFUSAL_TEXT.blocked).not.toMatch(/block/i);
  });
});

describe('afterLeave and canStartNow', () => {
  it('hands the lobby to the earliest remaining member when the host leaves', () => {
    expect(afterLeave(ME, ME, [A, B])).toEqual({ hostId: A, cancelled: false });
    expect(afterLeave(ME, A, [ME, B])).toEqual({ hostId: ME, cancelled: false });
    expect(afterLeave(ME, ME, [])).toEqual({ cancelled: true });
  });

  it('needs an open lobby with two players to start early', () => {
    expect(canStartNow('open', 2)).toBe(true);
    expect(canStartNow('open', 1)).toBe(false);
    expect(canStartNow('filled', 4)).toBe(false);
  });
});

describe('channel names', () => {
  it('takes the lowest free number', () => {
    expect(nextChannelName('Valorant', 'voice', [])).toBe('Valorant 1');
    expect(nextChannelName('Valorant', 'voice', ['Valorant 1', 'valorant 3', 'Valorant X'])).toBe(
      'Valorant 2',
    );
  });

  it('writes text channels the way Discord stores them', () => {
    expect(nextChannelName('Sea of Thieves', 'text', ['sea-of-thieves-1'])).toBe(
      'sea-of-thieves-2',
    );
    expect(nextChannelName("Tom Clancy's Rainbow Six® Siege", 'text', [])).toBe(
      'tom-clancys-rainbow-six-siege-1',
    );
  });

  it('copes with symbols that mean something in a pattern, and long names', () => {
    expect(nextChannelName('R.E.P.O.', 'voice', ['R.E.P.O. 1', 'RXEXPXOX 2'])).toBe('R.E.P.O. 2');
    expect(nextChannelName('x'.repeat(150), 'voice', []).length).toBeLessThanOrEqual(100);
  });
});

describe('usableCategories', () => {
  it('keeps the admin order, skipping missing and full categories', () => {
    expect(
      usableCategories([
        { categoryId: '1', exists: false, childCount: 0 },
        { categoryId: '2', exists: true, childCount: CATEGORY_CHANNEL_LIMIT },
        { categoryId: '3', exists: true, childCount: 49 },
        { categoryId: '4', exists: true, childCount: 0 },
      ]),
    ).toEqual(['3', '4']);
  });
});

describe('channelDecision', () => {
  const created = new Date('2026-11-24T12:00:00Z');
  const at = (minutes: number) => new Date(created.getTime() + minutes * 60_000);
  const channel = (over: Partial<TempChannel>): TempChannel => ({
    channelId: '1',
    guildId: '2',
    lobbyId: 1,
    kind: 'voice',
    name: 'Valorant 1',
    occupants: 0,
    hadMember: false,
    lastActivityAt: null,
    createdAt: created,
    ...over,
  });

  it('deletes an unused voice channel only after the timer', () => {
    expect(channelDecision(channel({}), 10, at(9))).toEqual({ action: 'keep', checkAt: at(10) });
    expect(channelDecision(channel({}), 10, at(10))).toEqual({ action: 'delete' });
  });

  it('never deletes a voice channel with someone inside', () => {
    expect(channelDecision(channel({ occupants: 1, hadMember: true }), 10, at(999))).toEqual({
      action: 'keep',
      checkAt: null,
    });
  });

  it('gives a used voice channel a short grace after the last leave', () => {
    const left = at(30);
    const used = channel({ hadMember: true, lastActivityAt: left });
    expect(channelDecision(used, 10, new Date(left.getTime() + 10_000))).toEqual({
      action: 'keep',
      checkAt: new Date(left.getTime() + LAST_LEAVE_GRACE_MS),
    });
    expect(channelDecision(used, 10, new Date(left.getTime() + LAST_LEAVE_GRACE_MS))).toEqual({
      action: 'delete',
    });
  });

  it('keeps a text channel alive while people write in it', () => {
    const text = channel({ kind: 'text', lastActivityAt: at(25) });
    expect(channelDecision(text, 10, at(30))).toEqual({ action: 'keep', checkAt: at(35) });
    expect(channelDecision(text, 10, at(35))).toEqual({ action: 'delete' });
    expect(channelDecision(channel({ kind: 'text' }), 10, at(10))).toEqual({ action: 'delete' });
  });
});

describe('lobbyChannelOverwrites', () => {
  const guild = '200000000000000000';
  const bot = '300000000000000000';
  const allowOf = (list: ReturnType<typeof lobbyChannelOverwrites>, id: string) =>
    BigInt(list.find((o) => o.id === id)?.allow ?? '0');

  it('hides a voice channel from everyone but its members and the bot', () => {
    const list = lobbyChannelOverwrites('voice', guild, [A, B, A], bot);
    expect(list.map((o) => o.id)).toEqual([guild, A, B, bot]);
    const everyone = list[0];
    expect(everyone?.type).toBe(OverwriteType.Role);
    const denied = BigInt(everyone?.deny ?? '0');
    expect(denied & PermissionFlagsBits.ViewChannel).toBeTruthy();
    expect(denied & PermissionFlagsBits.Connect).toBeTruthy();
    expect(allowOf(list, A) & PermissionFlagsBits.Connect).toBeTruthy();
    expect(allowOf(list, A) & PermissionFlagsBits.ManageChannels).toBeFalsy();
    expect(allowOf(list, bot) & PermissionFlagsBits.ManageChannels).toBeTruthy();
  });

  it('lets text channel members write and read history', () => {
    const list = lobbyChannelOverwrites('text', guild, [A], bot);
    expect(allowOf(list, A) & PermissionFlagsBits.SendMessages).toBeTruthy();
    expect(allowOf(list, A) & PermissionFlagsBits.ReadMessageHistory).toBeTruthy();
    expect(list.filter((o) => o.id === bot)).toHaveLength(1);
  });
});

describe('buildLobbyPost', () => {
  const lobby = (over: Partial<Lobby> = {}): Lobby => ({
    id: 7,
    guildId: '1',
    hostId: A,
    gameId: 1,
    modeId: 2,
    size: 5,
    note: 'chill games, mic please',
    status: 'open',
    postChannelId: '3',
    postMessageId: '4',
    failureReason: null,
    createdAt: new Date('2026-11-24T12:00:00Z'),
    expiresAt: new Date('2026-11-24T12:30:00Z'),
    closedAt: null,
    deliveredAt: null,
    ...over,
  });
  const view = (
    over: Partial<Lobby> = {},
    members = 2,
    channels: TempChannel[] = [],
  ): LobbyView => ({
    lobby: lobby(over),
    gameName: 'Valorant',
    hasIngameVoice: false,
    modeName: 'Competitive',
    members: Array.from({ length: members }, (_, i) => ({
      userId: i === 0 ? A : String(400000000000000000n + BigInt(i)),
      joinedAt: new Date(),
    })),
    channels,
  });
  const json = (v: LobbyView) => buildLobbyPost(v).components.map((c) => c.toJSON());
  const ids = (v: LobbyView) => JSON.stringify(json(v)).match(/lobby:[a-z]+:\d+/g) ?? [];

  it('shows the game, mode, count and host, with the four buttons while open', () => {
    const text = JSON.stringify(json(view()));
    expect(text).toContain('Valorant · Competitive');
    expect(text).toContain('2 of 5');
    expect(text).toContain('3 places left');
    expect(text).toContain(`hosted by <@${A}>`);
    expect(ids(view())).toEqual([
      'lobby:join:7',
      'lobby:leave:7',
      'lobby:start:7',
      'lobby:cancel:7',
    ]);
    for (const id of ids(view())) expect(parseCustomId(id)).toBeDefined();
  });

  it('drops the buttons once closed, and links the channel', () => {
    const channel: TempChannel = {
      channelId: '555555555555555555',
      guildId: '1',
      lobbyId: 7,
      kind: 'voice',
      name: 'Valorant 1',
      occupants: 0,
      hadMember: false,
      lastActivityAt: null,
      createdAt: new Date(),
    };
    const filled = view({ status: 'filled' }, 5, [channel]);
    expect(ids(filled)).toEqual([]);
    expect(JSON.stringify(json(filled))).toContain('<#555555555555555555>');
    for (const status of ['expired', 'cancelled', 'failed', 'started'] as const) {
      expect(ids(view({ status, failureReason: 'no category' }))).toEqual([]);
    }
  });

  it('says the channel has closed once it is gone, instead of linking "#unknown"', () => {
    const played = JSON.stringify(json(view({ status: 'filled', deliveredAt: new Date() }, 5)));
    expect(played).toContain('its channel has closed');
    expect(played).not.toContain('<#');
    const pending = JSON.stringify(json(view({ status: 'filled' }, 5)));
    expect(pending).toContain('Setting up your channel');
  });

  it('stays within Discord limits with 99 members', () => {
    const big = view({ size: 99 }, 99);
    const counted = countComponents(json(big));
    expect(counted.components).toBeLessThanOrEqual(PANEL_LIMITS.components);
    expect(counted.text).toBeLessThanOrEqual(PANEL_LIMITS.text);
  });
});
