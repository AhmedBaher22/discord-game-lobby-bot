import { describe, expect, it } from 'vitest';
import {
  checkEligibility,
  type Candidate,
  type NotifyRequest,
  type SkipReason,
} from '../../src/domain/players/eligibility.js';
import { DEFAULT_PREFERENCES } from '../../src/domain/players/profile.js';
import { RelationGraph } from '../../src/domain/players/relations.js';

const HOST = '100000000000000001';
const USER = '100000000000000002';
const GAME = 7;
const NOW = new Date('2026-11-16T12:00:00Z');

function candidate(
  overrides: Omit<Partial<Candidate>, 'live'> & { live?: Partial<Candidate['live']> } = {},
) {
  const { live, prefs, ...rest } = overrides;
  return {
    userId: USER,
    hasGame: true,
    mutedGuild: false,
    relation: null,
    ...rest,
    prefs: { ...DEFAULT_PREFERENCES, ...prefs },
    live: {
      status: 'online' as const,
      busy: false,
      playingGameIds: [],
      hasNotPlayingRole: false,
      ...live,
    },
  } satisfies Candidate;
}

function request(overrides: Partial<NotifyRequest> = {}): NotifyRequest {
  return {
    hostId: HOST,
    gameId: GAME,
    memberIds: new Set(),
    now: NOW,
    isFriendOfHost: () => false,
    targetIds: null,
    ...overrides,
  };
}

const reason = (c: Candidate, r = request()) => {
  const verdict = checkEligibility(c, r);
  return verdict.notify ? `notify:${verdict.as}` : verdict.reason;
};

describe('checkEligibility', () => {
  it('notifies an online player who has the game, with default settings', () => {
    expect(reason(candidate())).toBe('notify:online');
  });

  it.each<[string, Candidate, NotifyRequest | undefined, SkipReason]>([
    ['the host', candidate({ userId: HOST }), undefined, 'host_or_member'],
    ['a lobby member', candidate(), request({ memberIds: new Set([USER]) }), 'host_or_member'],
    ['an ignore either way', candidate({ relation: 'ignore' }), undefined, 'relation'],
    ['a block either way', candidate({ relation: 'block' }), undefined, 'relation'],
    ['no game on the list', candidate({ hasGame: false }), undefined, 'game_not_listed'],
    [
      'the "not playing" role',
      candidate({ live: { hasNotPlayingRole: true } }),
      undefined,
      'not_playing_role',
    ],
    ['a muted server', candidate({ mutedGuild: true }), undefined, 'server_muted'],
    [
      'an active pause',
      candidate({
        prefs: { ...DEFAULT_PREFERENCES, pausedUntil: new Date(NOW.getTime() + 60_000) },
      }),
      undefined,
      'paused',
    ],
    ['offline or invisible', candidate({ live: { status: 'offline' } }), undefined, 'offline'],
    ['Do Not Disturb', candidate({ live: { status: 'dnd' } }), undefined, 'do_not_disturb'],
    [
      'playing anything',
      candidate({ live: { busy: true, playingGameIds: [99] } }),
      undefined,
      'in_game',
    ],
    ['playing an unknown game', candidate({ live: { busy: true } }), undefined, 'in_game'],
    [
      'idle, idle set to friends, not a friend',
      candidate({ live: { status: 'idle' } }),
      undefined,
      'idle_scope',
    ],
    [
      'online, set to nobody',
      candidate({ prefs: { ...DEFAULT_PREFERENCES, onlineScope: 'nobody' } }),
      undefined,
      'online_scope',
    ],
    [
      'online, set to friends, not a friend',
      candidate({ prefs: { ...DEFAULT_PREFERENCES, onlineScope: 'friends' } }),
      undefined,
      'online_scope',
    ],
    [
      'outside a targeted lobby',
      candidate(),
      request({ targetIds: new Set(['1']) }),
      'not_targeted',
    ],
  ])('skips %s', (_label, c, r, expected) => {
    expect(reason(c, r)).toBe(expected);
  });

  it('lets a finished pause through', () => {
    const c = candidate({
      prefs: { ...DEFAULT_PREFERENCES, pausedUntil: new Date(NOW.getTime() - 1) },
    });
    expect(reason(c)).toBe('notify:online');
  });

  it('allows the same game while playing, only for people who chose it', () => {
    const playing = { busy: true, playingGameIds: [GAME] };
    expect(reason(candidate({ live: playing }))).toBe('in_game');
    const sameGame = { ...DEFAULT_PREFERENCES, whilePlaying: 'same_game' as const };
    expect(reason(candidate({ live: playing, prefs: sameGame }))).toBe('notify:online');
    expect(reason(candidate({ live: { busy: true, playingGameIds: [99] }, prefs: sameGame }))).toBe(
      'in_game',
    );
  });

  it('notifies idle people about friends only by default, and everyone if they chose it', () => {
    const idle = { status: 'idle' as const };
    const friend = request({ isFriendOfHost: (id) => id === USER });
    expect(reason(candidate({ live: idle }), friend)).toBe('notify:idle');
    const everyone = { ...DEFAULT_PREFERENCES, idleScope: 'everyone' as const };
    expect(reason(candidate({ live: idle, prefs: everyone }))).toBe('notify:idle');
    const nobody = { ...DEFAULT_PREFERENCES, idleScope: 'nobody' as const };
    expect(reason(candidate({ live: idle, prefs: nobody }), friend)).toBe('idle_scope');
  });

  it('notifies a targeted person', () => {
    expect(reason(candidate(), request({ targetIds: new Set([USER]) }))).toBe('notify:online');
  });

  it('applies the rules in the planned order', () => {
    // Everything wrong at once: the earliest rule is the one reported.
    const everything = candidate({
      relation: 'block',
      hasGame: false,
      mutedGuild: true,
      live: { status: 'offline', hasNotPlayingRole: true, busy: true },
    });
    expect(reason(everything)).toBe('relation');
    expect(reason({ ...everything, relation: null })).toBe('game_not_listed');
    expect(reason({ ...everything, relation: null, hasGame: true })).toBe('not_playing_role');
  });

  it('checks 5,000 candidates quickly', () => {
    const people = Array.from({ length: 5_000 }, (_, i) =>
      candidate({ userId: String(200000000000000000n + BigInt(i)) }),
    );
    const r = request();
    const started = performance.now();
    const notified = people.filter((c) => checkEligibility(c, r).notify).length;
    expect(notified).toBe(5_000);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe('RelationGraph', () => {
  it('is symmetric and keeps the stronger entry', () => {
    const graph = new RelationGraph();
    graph.add('1', '2', 'ignore');
    graph.add('2', '1', 'block');
    graph.add('3', '4', 'ignore');
    expect(graph.between('1', '2')).toBe('block');
    expect(graph.between('2', '1')).toBe('block');
    expect(graph.conflict('4', '3')).toBe(true);
    expect(graph.conflict('1', '3')).toBe(false);
    expect(graph.size).toBe(2);
  });
});
